/**
 * What the Claude Code bridge can ask the app: read the project (summaries, footage analysis,
 * descriptions, transcripts, timelines, search) and propose edits into the approval queue.
 * Nothing here changes the project.
 */
import { basename } from 'node:path';

import type { Rhythm } from '../../shared/model/rhythm';
import { musicSections } from '../../shared/music-sections';
import { readFileSync } from 'node:fs';

import { z } from 'zod';

import type { BridgeRequest } from '../../shared/ai/bridge-protocol';
import { ProposableCommandSchema } from '../../shared/ai/proposal';
import { cutPoints, CUT_POINT_LABELS } from '../../shared/analysis/cut-points';
import { FootageAnalysisSchema, shotTags } from '../../shared/analysis/shots';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { sequenceDuration } from '../../shared/timeline/invariants';
import { FRAME_RATES } from '../../shared/time';
import { msToFrame, sentences } from '../../shared/transcript';
import type { Transcript } from '../../shared/transcript';
import type { PendingJob } from '../../shared/ai/job-request';
import type { MediaService } from '../media/media-service';
import type { ProjectService } from '../project/project-service';
import { getRhythm, getStyleProfile } from '../media/media-repository';
import { listNotes, searchNotes } from '../search/footage-notes';
import type { AiDecision } from '../app-store';
import type { MusicTiming } from '../../shared/timeline/recipe-plan';
import type { Still } from './frames';
import type { JobRequestService } from './job-requests';
import type { ProposalService } from './proposals';

export interface AssistantApiDeps {
  readonly projects: ProjectService;
  readonly media: MediaService;
  readonly proposals: ProposalService;
  readonly jobs: JobRequestService;
  /** The user lets Claude's proposals apply as soon as they're valid (off by default). */
  readonly autoApply: () => boolean;
  /** Builds the command that generates a sequence from a recipe (and a song). */
  readonly generate: (
    recipeId: string,
    musicMediaId: string | null,
    timing: MusicTiming,
  ) => Result<unknown>;
  /** Still frames from a clip (small JPEGs), for Claude to look at. */
  readonly stills: (
    mediaId: string,
    at: readonly number[] | undefined,
    count: number | undefined,
  ) => Promise<Result<Still[]>>;
  /** The user's preferences and what they did with past proposals. */
  readonly style: () => { preferences: string; decisions: readonly AiDecision[] };
}

/** A reference's tempo, without the full beat list. */
function tempoOf(rhythm: Rhythm | undefined): { bpm: number | null; confidence: number } | null {
  return rhythm === undefined ? null : { bpm: rhythm.bpm, confidence: rhythm.confidence };
}

const TIME_UNITS =
  'Timeline positions and lengths (start, duration, at, delta) are integer frames at the sequence frame rate. ' +
  'sourceIn is in frames of the media’s own rate. Shot and transcript times below are in the media’s frames.';

export function assistantHandler(
  deps: AssistantApiDeps,
): (request: BridgeRequest) => Promise<Result<unknown>> {
  return (request) =>
    request.method === 'frames'
      ? deps.stills(request.mediaId, request.at, request.count)
      : request.method === 'job'
        ? askJob(deps, request.request, request.why)
        : request.method === 'propose' || request.method === 'proposeSequence'
          ? applyIfAllowed(deps, answer(deps, request))
          : Promise.resolve(answer(deps, request));
}

function answer(deps: AssistantApiDeps, request: BridgeRequest): Result<unknown> {
  const target = deps.projects.currentTarget();
  const snapshot = deps.projects.snapshot();
  if (target === null || snapshot === null) {
    return err(appError('NOT_FOUND', 'No project is open in the app'));
  }
  const library = deps.media.library();
  switch (request.method) {
    case 'project':
      return ok({
        name: snapshot.name,
        timeUnits: TIME_UNITS,
        sequences: deps.projects.timeline().sequences.map((sequence) => ({
          id: sequence.sequence.id,
          name: sequence.sequence.name,
          width: sequence.sequence.width,
          height: sequence.sequence.height,
          frameRate: sequence.sequence.frameRate,
          lengthFrames: sequenceDuration(sequence),
          clips: sequence.clips.length,
          tracks: sequence.tracks.map((track) => ({
            id: track.id,
            kind: track.kind,
            index: track.index,
            name: track.name,
          })),
        })),
        mediaCount: library.media.length,
      });
    case 'media':
      return ok(
        library.media.map((item) => ({
          id: item.id,
          fileName: item.fileName,
          ...(item.displayName === null ? {} : { name: item.displayName }),
          kind: item.kind,
          role: item.role,
          seconds: Number((item.info.durationUs / 1_000_000).toFixed(2)),
          frameRate: item.info.video?.frameRate ?? null,
          size:
            item.info.video === null
              ? null
              : `${String(item.info.video.width)}×${String(item.info.video.height)}`,
          folder: basename(item.folder),
          recordedAt: item.recordedAt,
          favourite: item.favourite,
          tags: item.tags,
          shotsAnalysed: item.derived.shots?.status === 'ready',
          transcribed: item.derived.transcript?.status === 'ready',
          ...(item.role === 'reference' ? { note: 'A reference: never placed on a timeline' } : {}),
        })),
      );
    case 'frames':
    case 'job':
      return err(appError('INTERNAL', 'Answered separately')); // see assistantHandler
    case 'jobStatus': {
      const job = deps.jobs.get(request.requestId);
      return job === undefined
        ? err(appError('NOT_FOUND', 'No request with that id'))
        : ok(jobReply(job));
    }
    case 'mediaDetails': {
      const item = library.media.find((candidate) => candidate.id === request.mediaId);
      if (item === undefined) {
        return err(appError('NOT_FOUND', 'No media with that id'));
      }
      const shotsFile = deps.media.resolveAsset('shots', item.id);
      let analysis = null;
      if (shotsFile !== null) {
        try {
          const parsed = FootageAnalysisSchema.safeParse(
            JSON.parse(readFileSync(shotsFile.path, 'utf8')),
          );
          analysis = parsed.success ? parsed.data : null;
        } catch {
          analysis = null;
        }
      }
      const descriptions = listNotes(target.db, item.id, 'description');
      const transcript = deps.media.transcript(item.id);
      const rate = item.info.video?.frameRate ?? snapshot.settings.frameRate;
      return ok({
        id: item.id,
        fileName: item.fileName,
        ...(item.displayName === null ? {} : { name: item.displayName }),
        folder: basename(item.folder),
        recordedAt: item.recordedAt,
        frameRate: rate,
        lengthFrames: msToFrame(item.info.durationUs / 1000, rate, 'floor'),
        shots:
          analysis?.shots.map((shot) => ({
            from: shot.from,
            to: shot.to,
            keyFrame: shot.keyFrame,
            tags: shotTags(shot),
            description: descriptions.find((note) => note.from === shot.from)?.text ?? null,
          })) ?? 'not analysed yet (the user can click Analyse shots)',
        descriptions: descriptions.map((note) => ({
          from: note.from,
          to: note.to,
          text: note.text,
        })),
        cutPoints:
          analysis === null
            ? []
            : cutPoints(analysis, []).map((point) => ({
                frame: point.frame,
                kind: CUT_POINT_LABELS[point.kind],
              })),
        transcript: transcript.ok
          ? {
              language: item.language,
              sentences: sentences(transcript.value.transcript.words).map((sentence) => ({
                from: msToFrame(sentence.from, rate, 'floor'),
                to: msToFrame(sentence.to, rate, 'ceil'),
                start: sentence.start,
                count: sentence.count,
                text: sentence.text,
                corrected: correctedBy(transcript.value.transcript, sentence.start, sentence.count),
              })),
            }
          : 'not transcribed',
      });
    }
    case 'timeline': {
      const sequence = deps.projects
        .timeline()
        .sequences.find((candidate) => candidate.sequence.id === request.sequenceId);
      if (sequence === undefined) {
        return err(appError('NOT_FOUND', 'No sequence with that id'));
      }
      const names = new Map(library.media.map((item) => [item.id, item.fileName]));
      return ok({
        ...sequence,
        timeUnits: TIME_UNITS,
        clips: sequence.clips.map((clip) => ({
          ...clip,
          fileName: names.get(clip.mediaId) ?? null,
        })),
      });
    }
    case 'search':
      return ok(searchNotes(target.db, request.query, 40));
    case 'references':
      return ok(
        library.media
          .filter((item) => item.role === 'reference')
          .map((item) => {
            const profile = getStyleProfile(target.db, item.id);
            return {
              id: item.id,
              fileName: item.fileName,
              analysed: profile !== undefined,
              ...(profile === undefined
                ? {}
                : {
                    frameRate: profile.frameRate,
                    size: `${String(profile.width)}×${String(profile.height)}`,
                    pacing: profile.pacing,
                    tempo: tempoOf(getRhythm(target.db, item.id)),
                    audio: profile.audio,
                    shots: profile.shots,
                  }),
            };
          }),
      );
    case 'music': {
      const item = library.media.find((candidate) => candidate.id === request.mediaId);
      if (item === undefined) {
        return err(appError('NOT_FOUND', 'No media with that id'));
      }
      const rhythm = getRhythm(target.db, item.id);
      if (rhythm === undefined) {
        return err(appError('NOT_FOUND', 'No beat analysis yet — the user can click Detect beats'));
      }
      const beats = rhythm.beatsUs.map((us) => Number((us / 1_000_000).toFixed(3)));
      return ok({
        fileName: item.fileName,
        bpm: rhythm.bpm,
        confidence: rhythm.confidence,
        note: 'Times are seconds from the start of the song.',
        sections:
          rhythm.energyDb === undefined
            ? 'not measured (detect beats again to get sections)'
            : musicSections(rhythm.energyDb, beats),
        beats: beats.slice(0, 1000),
      });
    }
    case 'recipes':
      return ok({
        note: 'Change a recipe with recipe.update (the whole recipe), or make one with recipe.create (a fresh recipeId). Slot notes are the shot list: what to film or place in each slot. Lengths are in beats of the music (or seconds when beats is null). shape: "footage" (default) makes sequences the footage’s shape; "reference" uses the recipe’s width × height (the reference’s shape) — only when the user asks for it.',
        recipes: deps.projects.recipes(),
      });
    case 'style': {
      const { preferences, decisions } = deps.style();
      const byKind = new Map<string, { applied: number; rejected: number }>();
      for (const made of decisions) {
        for (const label of made.labels) {
          const counts = byKind.get(label) ?? { applied: 0, rejected: 0 };
          counts[made.outcome] += 1;
          byKind.set(label, counts);
        }
      }
      return ok({
        preferences: preferences === '' ? 'none written yet' : preferences,
        note: 'Respect these preferences; avoid the kinds of change the user usually rejects.',
        byKindOfChange: Object.fromEntries(byKind),
        recent: decisions.slice(0, 12).map((made) => `${made.outcome}: ${made.title}`),
      });
    }
    case 'notes': {
      const sequence = deps.projects
        .timeline()
        .sequences.find((candidate) => candidate.sequence.id === request.sequenceId);
      if (sequence === undefined) {
        return err(appError('NOT_FOUND', 'No sequence with that id'));
      }
      const names = new Map(library.media.map((item) => [item.id, item.fileName]));
      return ok({
        timeUnits: TIME_UNITS,
        notes: sequence.markers
          .filter((marker) => marker.note.trim() !== '')
          .map((marker) => ({
            markerId: marker.id,
            start: marker.start,
            duration: marker.duration,
            note: marker.note,
            clipsUnder: sequence.clips
              .filter(
                (clip) =>
                  clip.start < marker.start + Math.max(1, marker.duration) &&
                  clip.start + clip.duration > marker.start,
              )
              .map((clip) => ({ clipId: clip.id, fileName: names.get(clip.mediaId) ?? null })),
          })),
      });
    }
    case 'commands':
      return ok({
        timeUnits: TIME_UNITS,
        note: 'Every proposed command must match this schema; new ids (newIds) must be fresh UUIDs.',
        sequences:
          'sequence.create makes a blank sequence (fresh sequenceId and 4 trackIds: V1, V2, A1, A2); sequence.update changes name or size, and frame rate only while empty. Keep the footage’s shape: landscape footage makes a landscape sequence (e.g. 1920×1080), even when a reference reel is vertical — change the shape only when the user asks. Match the footage’s frame rate (list_media) — DJI/Osmo footage is usually 29.97, i.e. {num: 30000, den: 1001}, not 30.',
        frameRates: FRAME_RATES,
        schema: z.toJSONSchema(ProposableCommandSchema, { unrepresentable: 'any' }),
      });
    case 'propose': {
      const result = deps.proposals.propose(request.proposal);
      if (!result.ok) {
        return err(
          appError(
            'VALIDATION',
            `Not queued — fix these and propose again: ${result.error
              .map((problem) => `item ${String(problem.item + 1)}: ${problem.message}`)
              .join('; ')}`,
          ),
        );
      }
      return ok({
        proposalId: result.value.id,
        status:
          'Waiting for the user to approve it in the app’s Assistant panel. Nothing has changed yet.',
      });
    }
    case 'proposeSequence': {
      const command = deps.generate(request.recipeId, request.musicMediaId, {
        startSeconds: request.musicStartSeconds,
        lengthSeconds: request.lengthSeconds,
        fadeOutSeconds: request.fadeOutSeconds,
      });
      if (!command.ok) {
        return command;
      }
      const result = deps.proposals.propose({
        title: request.title,
        explanation: request.why,
        items: [{ command: command.value, why: request.why }],
      });
      return result.ok
        ? ok({
            proposalId: result.value.id,
            status:
              'Waiting for the user to approve it in the app’s Assistant panel. Nothing has changed yet.',
          })
        : err(appError('VALIDATION', result.error.map((problem) => problem.message).join('; ')));
    }
    case 'proposal': {
      const proposal = deps.proposals.get(request.proposalId);
      return proposal === undefined
        ? err(appError('NOT_FOUND', 'No proposal with that id'))
        : ok({
            title: proposal.title,
            status: proposal.status,
            items: proposal.items.map((item) => ({
              id: item.id,
              label: item.label,
              state: item.state,
            })),
          });
    }
  }
}

/** Who corrected these words, if anyone ('user' sentences are off limits to Claude). */
function correctedBy(
  transcript: Transcript,
  start: number,
  count: number,
): 'user' | 'claude' | null {
  const words = transcript.words.slice(start, start + count);
  return words.some((word) => word.edited === 'hand')
    ? 'user'
    : words.some((word) => word.edited === 'ai')
      ? 'claude'
      : null;
}

async function askJob(
  deps: AssistantApiDeps,
  request: Record<string, unknown>,
  why: string,
): Promise<Result<unknown>> {
  if (deps.projects.currentTarget() === null) {
    return err(appError('NOT_FOUND', 'No project is open in the app'));
  }
  const job = await deps.jobs.ask(request, why);
  return job.ok ? ok(jobReply(job.value)) : job;
}

/** What Claude is told about a request. */
function jobReply(job: PendingJob): Record<string, unknown> {
  const next: Record<PendingJob['status'], string> = {
    waiting:
      'Waiting for the user to allow it in the app’s Assistant panel. Check later with get_request.',
    allowed: job.outcome ?? 'Done.',
    denied: 'The user said no — don’t ask again for the same thing unless they say so.',
    expired: 'Nobody answered in time.',
    failed: `It didn’t work: ${job.outcome ?? 'unknown reason'}`,
  };
  return { requestId: job.id, status: job.status, summary: job.summary, result: next[job.status] };
}

const Queued = z.object({ proposalId: z.uuid() });

/**
 * With "Apply straight away" on, a valid proposal is approved and applied at once (a timeline
 * proposal as one undo step). Alternatives (option groups) still wait: the user picks one.
 */
async function applyIfAllowed(
  deps: AssistantApiDeps,
  queued: Result<unknown>,
): Promise<Result<unknown>> {
  const parsed = queued.ok ? Queued.safeParse(queued.value) : null;
  const proposal =
    parsed?.success === true ? deps.proposals.get(parsed.data.proposalId) : undefined;
  if (!deps.autoApply() || proposal?.group !== null) {
    return queued;
  }
  const approved = deps.proposals.approveAll(proposal.id);
  const applied = approved.ok ? await deps.proposals.apply(proposal.id) : approved;
  if (!applied.ok) {
    return ok({
      proposalId: proposal.id,
      status: `Couldn’t apply it straight away (${applied.error.message}) — it’s waiting in the Assistant panel instead.`,
    });
  }
  return ok({
    proposalId: proposal.id,
    status:
      proposal.kind === 'timeline'
        ? 'Applied (the user set “Apply straight away”). One ⌘Z undoes all of it.'
        : 'Applied (the user set “Apply straight away”); each change can be undone with ⌘Z.',
  });
}
