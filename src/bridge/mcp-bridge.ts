/**
 * Claude Code's way into the editor: an MCP server on stdio that forwards each tool call to the
 * running app over its private socket. It can read the project and propose edits; the user
 * approves them in the app. Started by Claude Code with --socket <assistant.sock> --token <file>.
 * (stdout carries the MCP protocol, so nothing else is printed there.)
 */
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import type { Socket } from 'node:net';

import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

import { TRANSCRIPTION_LANGUAGES } from '../shared/transcription';
import { BridgeResponseSchema, MAX_FRAMES } from '../shared/ai/bridge-protocol';

const argument = (name: string): string | undefined => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
};
const socketPath = argument('--socket');
const tokenPath = argument('--token');
if (socketPath === undefined || tokenPath === undefined) {
  process.stderr.write('Usage: mcp-bridge --socket <assistant.sock> --token <token file>\n');
  process.exit(2);
}

let connection: Socket | null = null;
let nextId = 1;
const waiting = new Map<
  number,
  (response: { ok: boolean; value?: unknown; message?: string }) => void
>();

function open(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(path, () => {
      resolve(socket);
    });
    socket.once('error', reject);
    let buffered = '';
    socket.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      let newline = buffered.indexOf('\n');
      while (newline !== -1) {
        const parsed = BridgeResponseSchema.safeParse(JSON.parse(buffered.slice(0, newline)));
        buffered = buffered.slice(newline + 1);
        if (parsed.success) {
          const reply = parsed.data;
          waiting.get(reply.id)?.(
            reply.ok
              ? { ok: true, value: reply.value }
              : { ok: false, message: reply.error.message },
          );
          waiting.delete(reply.id);
        }
        newline = buffered.indexOf('\n');
      }
    });
    socket.on('close', () => {
      connection = null;
      for (const [id, resolveWaiting] of waiting) {
        resolveWaiting({ ok: false, message: 'The app closed the connection' });
        waiting.delete(id);
      }
    });
  });
}

/** One request to the app; a readable error if it isn't running or the bridge isn't allowed. */
async function ask(
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ ok: boolean; value?: unknown; message?: string }> {
  if (socketPath === undefined || tokenPath === undefined) {
    return { ok: false, message: 'No socket or token path' };
  }
  try {
    connection ??= await open(socketPath);
  } catch {
    return { ok: false, message: unreachable() };
  }
  let token: string;
  try {
    token = readFileSync(tokenPath, 'utf8').trim();
  } catch {
    return {
      ok: false,
      message: 'The app’s access token is missing — turn the connection off and on in Settings.',
    };
  }
  const id = nextId++;
  const socket = connection;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    socket.write(`${JSON.stringify({ id, token, method, ...params })}\n`);
  });
}

const text = (value: unknown): { content: { type: 'text'; text: string }[] } => ({
  content: [
    { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) },
  ],
});

async function tool(
  method: string,
  params: Record<string, unknown> = {},
): Promise<{
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}> {
  const reply = await ask(method, params);
  return reply.ok ? text(reply.value) : { ...text(reply.message ?? 'Failed'), isError: true };
}

/**
 * Why the app can't be reached, as plainly as the bridge can tell. (Claude Code lists this bridge
 * as connected whenever the bridge itself runs, even if the app is closed.)
 */
function unreachable(): string {
  const steps =
    'Ask the user to open AI Video Editor and check Settings › Claude Code › “Allow Claude Code to connect” (or click Reopen in the Assistant panel), then try again. Don’t work around it by reading or writing the project’s files.';
  if (socketPath !== undefined && existsSync(socketPath)) {
    return `AI Video Editor isn’t answering — it may have quit or crashed. ${steps}`;
  }
  return `AI Video Editor isn’t open, or its Claude Code connection is off or closed. ${steps}`;
}

const server = new McpServer({ name: 'ai-video-editor', version: '1.0.0' });

server.registerTool(
  'get_project',
  {
    description:
      'The project open in AI Video Editor: its sequences (ids, size, frame rate, length, tracks) and how time is counted. Start here.',
    inputSchema: z.object({}),
  },
  () => tool('project'),
);

server.registerTool(
  'list_media',
  {
    description:
      'The footage and sound in the project: ids, names, folders (often the shooting day), recording times, lengths, tags, favourites, and whether shots are analysed or speech transcribed. References are for comparison only and never go on a timeline.',
    inputSchema: z.object({}),
  },
  () => tool('media'),
);

server.registerTool(
  'get_media_details',
  {
    description:
      'One clip in depth: its folder (often the shooting day, e.g. 2026-12-10) and recording time, its shots (frame ranges, plain tags like "Pans right" or "Shaky", descriptions), suggested cut points, and its transcript with frame times.',
    inputSchema: z.object({ mediaId: z.uuid() }),
  },
  ({ mediaId }) => tool('mediaDetails', { mediaId }),
);

const StillsSchema = z.array(
  z.object({ frame: z.number().int(), timecode: z.string(), jpeg: z.base64() }),
);

server.registerTool(
  'get_frames',
  {
    description:
      'Look at a clip: still frames as small images (long side 512 px), at given frames of the media’s own rate (e.g. shot key frames from get_media_details) or `count` spread evenly. Up to 12 per call. Use it to see what footage shows before describing, choosing or cutting it.',
    inputSchema: z.object({
      mediaId: z.uuid(),
      at: z.array(z.number().int().min(0)).min(1).max(MAX_FRAMES).optional(),
      count: z.number().int().min(1).max(MAX_FRAMES).optional(),
    }),
  },
  async ({ mediaId, at, count }) => {
    const reply = await ask('frames', {
      mediaId,
      ...(at === undefined ? {} : { at }),
      ...(count === undefined ? {} : { count }),
    });
    const stills = reply.ok ? StillsSchema.safeParse(reply.value) : null;
    if (stills?.success !== true) {
      return { ...text(reply.message ?? 'The app sent frames it couldn’t read'), isError: true };
    }
    return {
      content: stills.data.flatMap((still) => [
        { type: 'text' as const, text: `Frame ${String(still.frame)} (${still.timecode})` },
        { type: 'image' as const, data: still.jpeg, mimeType: 'image/jpeg' },
      ]),
    };
  },
);

server.registerTool(
  'get_timeline',
  {
    description:
      'A sequence as it is now: tracks, clips (with file names), markers (recipe slots) and text items.',
    inputSchema: z.object({ sequenceId: z.uuid() }),
  },
  ({ sequenceId }) => tool('timeline', { sequenceId }),
);

server.registerTool(
  'search_footage',
  {
    description:
      'Finds moments in the footage by what is in them or said in them (shot tags, descriptions, transcripts), e.g. "steady sunset" or a spoken phrase.',
    inputSchema: z.object({ query: z.string().max(200) }),
  },
  ({ query }) => tool('search', { query }),
);

server.registerTool(
  'get_references',
  {
    description:
      'Reference reels the user imported to copy a style from, as measured by the app: every shot (length, motion, colour), pacing, tempo and cuts on the beat, loudness. References are for comparison and never go on a timeline.',
    inputSchema: z.object({}),
  },
  () => tool('references'),
);

server.registerTool(
  'get_music',
  {
    description:
      'A song’s tempo, beats and sections (intro, build, drop, break, verse, outro, with energy 0–1) — for a montage that rises with the music: calm shots in quiet parts, fast cuts on the beat in the drop.',
    inputSchema: z.object({ mediaId: z.uuid() }),
  },
  ({ mediaId }) => tool('music', { mediaId }),
);

server.registerTool(
  'get_recipes',
  {
    description:
      'The project’s recipes: a reel’s structure as slots (length in beats, transition, note = what to film or place, camera hint). Propose recipe.update or recipe.create to change pacing or write a shot list; the user generates a sequence from a recipe in the app.',
    inputSchema: z.object({}),
  },
  () => tool('recipes'),
);

server.registerTool(
  'get_style_memory',
  {
    description:
      'The user’s editing preferences in their own words, and what they usually approve or reject. Read it before proposing, and follow it.',
    inputSchema: z.object({}),
  },
  () => tool('style'),
);

server.registerTool(
  'get_notes',
  {
    description:
      'The user’s timecoded notes on a sequence (markers with text) and the clips under each — e.g. "too long", "cut on the jump". Handle them together in one proposal when asked to address notes.',
    inputSchema: z.object({ sequenceId: z.uuid() }),
  },
  ({ sequenceId }) => tool('notes', { sequenceId }),
);

server.registerTool(
  'get_command_reference',
  {
    description:
      'The exact JSON schema of the timeline edit commands propose_edits accepts (trim, move, split, place, colour, speed, transitions, text, markers…). Read it before proposing.',
    inputSchema: z.object({}),
  },
  () => tool('commands'),
);

server.registerTool(
  'propose_edits',
  {
    description:
      'Proposes edits for the user to review in the app’s Assistant panel. Nothing changes until they approve. Give a short title, an explanation of the intent and expected result (say when unsure), and items: each a command (see get_command_reference) and why. Items apply in order to one sequence. If any item is invalid, nothing is queued and the reasons come back.',
    inputSchema: z.object({
      title: z.string().min(1).max(120),
      explanation: z.string().max(2000),
      group: z
        .string()
        .min(1)
        .max(60)
        .optional()
        .describe(
          'To offer alternatives (e.g. three colour treatments), give each the same group: applying one closes the others.',
        ),
      items: z
        .array(z.object({ command: z.record(z.string(), z.unknown()), why: z.string().max(500) }))
        .min(1)
        .max(50),
    }),
  },
  (proposal) => tool('propose', { proposal }),
);

server.registerTool(
  'propose_transcript_fixes',
  {
    description:
      'Proposes corrections to a clip’s transcript (misheard words, names, Tagalog heard as English in Taglish speech, punctuation) for the user to approve one by one. Use the sentences from get_media_details: start, count and the exact text as before. Sentences marked corrected: "user" are off limits. Keep the speaker’s own words and code-switching — fix mishearing, don’t translate or tidy up their style.',
    inputSchema: z.object({
      mediaId: z.uuid(),
      title: z.string().min(1).max(120),
      explanation: z.string().max(2000),
      fixes: z
        .array(
          z.object({
            start: z.number().int().min(0),
            count: z.number().int().min(1).max(500),
            before: z.string().max(2000),
            text: z.string().min(1).max(2000),
            why: z.string().max(500),
          }),
        )
        .min(1)
        .max(50),
    }),
  },
  ({ mediaId, title, explanation, fixes }) =>
    tool('propose', {
      proposal: {
        title,
        explanation,
        items: fixes.map(({ why, ...fix }) => ({
          command: { type: 'transcript.fix', mediaId, ...fix },
          why,
        })),
      },
    }),
);

server.registerTool(
  'propose_sequence_from_recipe',
  {
    description:
      'Proposes generating a new sequence from a recipe, on the beats of a song (musicMediaId, or null for timing in seconds): every slot marked, at the footage’s frame rate and shape (or the reference’s, when the recipe’s shape is "reference"). Optionally start partway into the song and set the reel’s length — one proposal instead of generating and trimming. The user approves it in the app; then fill the slots with propose_edits (timeline.place).',
    inputSchema: z.object({
      recipeId: z.uuid(),
      musicMediaId: z.uuid().nullable(),
      musicStartSeconds: z
        .number()
        .min(0)
        .nullable()
        .optional()
        .describe(
          'Where in the song to start, in seconds (moved to the nearest beat; that beat becomes 0:00). Omit for the first beat',
        ),
      lengthSeconds: z
        .number()
        .min(1)
        .max(3600)
        .nullable()
        .optional()
        .describe(
          'Reel length in seconds; the end is cut back to a whole beat. Close recipes stop early if their slots run out — use a loose recipe (it repeats the pattern) to fill a length',
        ),
      fadeOutSeconds: z
        .number()
        .min(0)
        .max(30)
        .optional()
        .describe('Fade the music out over its last N seconds (default 0)'),
      title: z.string().min(1).max(120),
      why: z.string().max(500),
    }),
  },
  (request) => tool('proposeSequence', request),
);

const ASKS =
  'The app asks the user to allow it first (unless they chose to let these run straight away); the call waits up to 90 s for their answer, then returns a requestId to check with get_request.';
const Language = z
  .enum(TRANSCRIPTION_LANGUAGES)
  .describe('auto, en (English), tl (Tagalog) or taglish (Tagalog and English mixed)');
const Why = z.string().max(500).describe('Why, in a sentence the user will see');

server.registerTool(
  'transcribe',
  {
    description: `Transcribes clips’ speech on the user’s Mac (whisper.cpp; no upload, no cost), optionally setting what they’re spoken in first. Replaces earlier transcripts of those clips, including corrections. ${ASKS}`,
    inputSchema: z.object({
      mediaIds: z.array(z.uuid()).min(1).max(50),
      language: Language.optional(),
      why: Why,
    }),
  },
  ({ mediaIds, language, why }) =>
    tool('job', {
      request: { type: 'transcribe', mediaIds, ...(language === undefined ? {} : { language }) },
      why,
    }),
);

server.registerTool(
  'analyse_shots',
  {
    description: `Analyses clips on the user’s Mac: shots, key frames, movement, blur, shake, suggested cut points (no upload, no cost). ${ASKS}`,
    inputSchema: z.object({ mediaIds: z.array(z.uuid()).min(1).max(50), why: Why }),
  },
  ({ mediaIds, why }) => tool('job', { request: { type: 'analyseShots', mediaIds }, why }),
);

server.registerTool(
  'set_transcription_language',
  {
    description: `Sets what clips are spoken in, for their next transcription (the user can undo it). ${ASKS}`,
    inputSchema: z.object({
      mediaIds: z.array(z.uuid()).min(1).max(50),
      language: Language,
      why: Why,
    }),
  },
  ({ mediaIds, language, why }) =>
    tool('job', { request: { type: 'setLanguage', mediaIds, language }, why }),
);

server.registerTool(
  'update_vocabulary',
  {
    description: `Adds names, places or slang to the transcription vocabulary, so Whisper spells them right next time (e.g. after fixing the same misheard name twice). ${ASKS}`,
    inputSchema: z.object({ words: z.array(z.string().min(1).max(60)).min(1).max(50), why: Why }),
  },
  ({ words, why }) => tool('job', { request: { type: 'addVocabulary', words }, why }),
);

server.registerTool(
  'save_shot_descriptions',
  {
    description: `Saves short descriptions of what a clip shows, after looking with get_frames — e.g. one per shot from get_media_details (same from/to replaces an earlier description). They become searchable in the app and in search_footage: describe once, search forever. Plain, specific and short: what’s in frame, the action, the light. ${ASKS}`,
    inputSchema: z.object({
      mediaId: z.uuid(),
      descriptions: z
        .array(
          z.object({
            from: z.number().int().min(0).describe('First frame (the media’s own rate)'),
            to: z.number().int().min(0),
            text: z.string().min(1).max(500),
          }),
        )
        .min(1)
        .max(200),
      why: Why,
    }),
  },
  ({ mediaId, descriptions, why }) =>
    tool('job', { request: { type: 'saveDescriptions', mediaId, descriptions }, why }),
);

server.registerTool(
  'get_request',
  {
    description:
      'Whether the user allowed a request (transcribe, analyse_shots, set_transcription_language, update_vocabulary, save_shot_descriptions) and what happened.',
    inputSchema: z.object({ requestId: z.uuid() }),
  },
  ({ requestId }) => tool('jobStatus', { requestId }),
);

server.registerTool(
  'get_proposal',
  {
    description: 'Whether the user approved, rejected or applied a proposal (and which items).',
    inputSchema: z.object({ proposalId: z.uuid() }),
  },
  ({ proposalId }) => tool('proposal', { proposalId }),
);

void server.connect(new StdioServerTransport());
