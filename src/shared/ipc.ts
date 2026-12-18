/**
 * IPC channel registry. Every channel is declared once here; main
 * validates requests and preload validates responses against these schemas, and `window.api`
 * types are derived from them.
 */
import { ApplyModeSchema, JobModeSchema, PendingJobSchema } from './ai/job-request';
import { SequenceTimelineSchema } from './model/timeline';
import { ProposalSchema } from './ai/proposal';
import { TranscriptionStatusSchema, VOCABULARY_MAX, WhisperModelIdSchema } from './transcription';
import { NoteSourceSchema, SearchHitSchema, StoredNoteSchema } from './analysis/search';
import { DESCRIPTION_MAX } from './ai/describe';
import { AiStatusSchema, ApiKeySchema, BridgeStatusSchema } from './ai/status';
import { z } from 'zod';

import { ColourParamsSchema } from './colour/grade';
import { GradePresetSchema, PresetNameSchema } from './colour/looks';
import { LookStatsSchema } from './colour/look-match';
import { LutInfoSchema } from './colour/luts';
import { SavedTextStyleSchema } from './text/styles';
import { ExportSettingsSchema, TextFramesSchema } from './export/settings';

import { UserEditCommandSchema } from './commands/edit-command';
import { ERROR_CODES } from './errors';
import { FfmpegStatusSchema } from './ffmpeg';
import { ImportReportSchema, JobSummarySchema } from './jobs';
import { LibrarySnapshotSchema, MediaRoleSchema } from './model/media';
import { RecipeSchema, StoredRecipeSchema } from './model/recipe';
import { ContextMenuSchema } from './context-menu';
import { RhythmSchema } from './model/rhythm';
import { StyleProfileSchema } from './model/style-profile';
import { ProjectSnapshotSchema, RecentProjectSchema } from './model/project';
import { TimelineSnapshotSchema, TextStyleSchema } from './model/timeline';
import { AppSettingsSchema, AppSettingsUpdateSchema } from './settings';

const Empty = z.object({}).strict().readonly();
const Nothing = z.null();
const SnapshotOrNull = ProjectSnapshotSchema.nullable();
const MediaIdsRequest = z
  .object({ mediaIds: z.array(z.uuid()).min(1).max(10_000).readonly() })
  .readonly();

export const AppInfoSchema = z
  .object({
    name: z.string(),
    version: z.string(),
    versions: z.object({ electron: z.string(), chrome: z.string(), node: z.string() }).readonly(),
  })
  .readonly();
export type AppInfo = z.infer<typeof AppInfoSchema>;

const channel = <Req extends z.ZodType, Res extends z.ZodType>(
  request: Req,
  response: Res,
): { readonly request: Req; readonly response: Res } => ({ request, response });

export const INVOKE_CHANNELS = {
  'app:getInfo': channel(Empty, AppInfoSchema),
  'app:nativeEdit': channel(z.object({ action: z.enum(['undo', 'redo']) }).readonly(), Nothing),
  /** Copies plain text (e.g. a shot list) — the renderer gets no clipboard permission itself. */
  'app:copyText': channel(z.object({ text: z.string().max(100_000) }).readonly(), Nothing),

  'project:getCurrent': channel(Empty, SnapshotOrNull),
  /** Shows a save dialog; null when the user cancels. */
  'project:create': channel(Empty, SnapshotOrNull),
  /** Shows an open dialog; null when the user cancels. */
  'project:open': channel(Empty, SnapshotOrNull),
  /** Only paths already in the recents list are accepted. */
  'project:openRecent': channel(
    z.object({ path: z.string().min(1) }).readonly(),
    ProjectSnapshotSchema,
  ),
  'project:saveAs': channel(Empty, SnapshotOrNull),
  'project:close': channel(Empty, Nothing),
  /** Deletes the open project's export caches (rebuilt on the next export). */
  'project:clearExportCache': channel(
    Empty,
    z.object({ freedBytes: z.number().int().nonnegative() }).readonly(),
  ),

  'recents:list': channel(Empty, z.array(RecentProjectSchema).readonly()),
  'recents:remove': channel(z.object({ path: z.string().min(1) }).readonly(), Nothing),

  'edit:apply': channel(
    z.object({ command: UserEditCommandSchema }).readonly(),
    ProjectSnapshotSchema,
  ),
  'edit:undo': channel(Empty, ProjectSnapshotSchema),
  'edit:redo': channel(Empty, ProjectSnapshotSchema),

  'ffmpeg:getStatus': channel(Empty, FfmpegStatusSchema),
  /** Shows a folder picker; returns the refreshed status (unchanged if cancelled). */
  'ffmpeg:chooseDir': channel(Empty, FfmpegStatusSchema),

  'settings:get': channel(Empty, AppSettingsSchema),
  'settings:update': channel(AppSettingsUpdateSchema, AppSettingsSchema),
  /** Whether AI is on and a Claude key is saved (never the key itself). */
  'ai:getStatus': channel(Empty, AiStatusSchema),
  /** Encrypts and saves a Claude API key (main only ever holds it). */
  'ai:saveKey': channel(z.object({ key: ApiKeySchema }).strict().readonly(), AiStatusSchema),
  'ai:removeKey': channel(Empty, AiStatusSchema),
  /** whisper.cpp found? Speech model on this Mac? */
  'transcription:getStatus': channel(Empty, TranscriptionStatusSchema),
  'transcription:setModel': channel(
    z.object({ id: WhisperModelIdSchema }).strict().readonly(),
    TranscriptionStatusSchema,
  ),
  /** Downloads the chosen speech model (the one network call besides Claude; user-clicked). */
  'transcription:downloadModel': channel(Empty, Nothing),
  /** Uses a model file the user downloaded themselves (checked against the published one). */
  'transcription:chooseModelFile': channel(Empty, TranscriptionStatusSchema),
  'transcription:removeModel': channel(Empty, TranscriptionStatusSchema),
  /** Names, places and slang passed to Whisper as a hint. */
  'transcription:getVocabulary': channel(Empty, z.string()),
  'transcription:setVocabulary': channel(
    z
      .object({ text: z.string().max(VOCABULARY_MAX) })
      .strict()
      .readonly(),
    Nothing,
  ),
  /** Describes a clip's analysed shots with Claude (sends a few small stills; user-confirmed). */
  'ai:describeShots': channel(z.object({ mediaId: z.uuid() }).strict().readonly(), Nothing),
  /** Assistant proposals waiting for (or past) the user's decision. */
  'assistant:list': channel(Empty, z.array(ProposalSchema).readonly()),
  /** Whether Claude Code may connect, and the command that registers the bridge. */
  'assistant:bridgeStatus': channel(Empty, BridgeStatusSchema),
  'assistant:setBridge': channel(
    z.object({ enabled: z.boolean() }).strict().readonly(),
    BridgeStatusSchema,
  ),
  /** The user's editing preferences, shared with the assistant (style memory). */
  'assistant:getPreferences': channel(Empty, z.string()),
  'assistant:setPreferences': channel(
    z
      .object({ text: z.string().max(2000) })
      .strict()
      .readonly(),
    Nothing,
  ),
  'assistant:setItem': channel(
    z
      .object({
        proposalId: z.uuid(),
        itemId: z.string().max(10),
        state: z.enum(['pending', 'approved', 'rejected']),
      })
      .strict()
      .readonly(),
    Nothing,
  ),
  'assistant:approveAll': channel(z.object({ proposalId: z.uuid() }).strict().readonly(), Nothing),
  /** The user changed a proposed value: the command is re-checked with the rest of the proposal. */
  'assistant:editItem': channel(
    z
      .object({ proposalId: z.uuid(), itemId: z.string().max(10), command: z.unknown() })
      .strict()
      .readonly(),
    Nothing,
  ),
  'assistant:reject': channel(z.object({ proposalId: z.uuid() }).strict().readonly(), Nothing),
  /** Jobs Claude Code asked for, waiting or decided. */
  'assistant:jobs': channel(Empty, z.array(PendingJobSchema).readonly()),
  'assistant:decideJob': channel(
    z.object({ id: z.uuid(), allow: z.boolean() }).strict().readonly(),
    PendingJobSchema,
  ),
  'assistant:getJobMode': channel(Empty, JobModeSchema),
  /** Claude's proposals: wait for approval, or apply as soon as they're valid. */
  'assistant:getApplyMode': channel(Empty, ApplyModeSchema),
  'assistant:setApplyMode': channel(
    z.object({ mode: ApplyModeSchema }).strict().readonly(),
    Nothing,
  ),
  'assistant:setJobMode': channel(z.object({ mode: JobModeSchema }).strict().readonly(), Nothing),
  /** Applies a proposal's approved items as one undoable edit. */
  'assistant:apply': channel(z.object({ proposalId: z.uuid() }).strict().readonly(), Nothing),
  /** The sequence with a proposal's approved items applied (shown, not saved). */
  'assistant:preview': channel(
    z.object({ proposalId: z.uuid() }).strict().readonly(),
    SequenceTimelineSchema,
  ),
  /** A clip's notes from one source (e.g. its shot descriptions). */
  'footage:notes': channel(
    z.object({ mediaId: z.uuid(), source: NoteSourceSchema }).strict().readonly(),
    z.array(StoredNoteSchema).readonly(),
  ),
  /** Edits a shot description (empty text removes it). */
  'footage:editDescription': channel(
    z
      .object({ id: z.number().int().positive(), text: z.string().max(DESCRIPTION_MAX) })
      .strict()
      .readonly(),
    Nothing,
  ),

  'library:get': channel(Empty, LibrarySnapshotSchema),
  /** Every sequence of the open project (empty when none is open). */
  'timeline:get': channel(Empty, TimelineSnapshotSchema),
  /** Shows a file or folder picker and starts an import job; null when cancelled. */
  'media:import': channel(
    z
      .object({
        mode: z.enum(['files', 'folder']),
        /** 'reference' imports read-only reference reels; default footage. */
        role: MediaRoleSchema.optional(),
      })
      .readonly(),
    z.object({ jobId: z.string() }).readonly().nullable(),
  ),
  /** Re-checks every media file on disk and updates online/missing status. */
  'media:checkMissing': channel(Empty, LibrarySnapshotSchema),
  /**
   * Shows a file picker for a missing item; on a verified match, relinks it and any other missing
   * items found in the same folder. Returns how many were relinked (0 if cancelled).
   */
  'media:relink': channel(
    z.object({ mediaId: z.uuid() }).readonly(),
    z.object({ relinked: z.number().int().nonnegative() }).readonly(),
  ),
  /** Asks for confirmation, then removes items from the project (never touches the files). */
  'media:remove': channel(MediaIdsRequest, z.object({ removed: z.boolean() }).readonly()),
  'media:createProxies': channel(MediaIdsRequest, Nothing),
  /** Noise-reduced copies of the sound, for clips set to reduce noise. */
  'media:denoise': channel(MediaIdsRequest, Nothing),
  /** Person masks and body pose for every frame (made by the app window's mask worker). */
  'media:makeMasks': channel(MediaIdsRequest, Nothing),
  /** Footage analysis: shots, key frames, brightness/blur/shake, movement, wipes. */
  'media:analyseShots': channel(MediaIdsRequest, Nothing),
  /** Transcribes speech, word by word, on this Mac (whisper.cpp). */
  'media:transcribe': channel(MediaIdsRequest, Nothing),
  /** Replaces some words of a transcript with corrected text (a sentence, typically). */
  'transcript:correct': channel(
    z
      .object({
        mediaId: z.uuid(),
        start: z.number().int().min(0),
        count: z.number().int().min(1).max(500),
        text: z.string().max(2000),
      })
      .strict()
      .readonly(),
    Nothing,
  ),
  /** Puts a corrected sentence back to Whisper's own words. */
  'transcript:restore': channel(
    z
      .object({
        mediaId: z.uuid(),
        start: z.number().int().min(0),
        count: z.number().int().min(1).max(500),
      })
      .strict()
      .readonly(),
    Nothing,
  ),
  /** Saves a clip's transcript as text or subtitles where the user chooses (false if cancelled). */
  'transcript:export': channel(
    z
      .object({ mediaId: z.uuid(), format: z.enum(['txt', 'srt']) })
      .strict()
      .readonly(),
    z.boolean(),
  ),
  /** Moments in the open project's footage matching what was typed (shots now; more later). */
  'footage:search': channel(
    z
      .object({ query: z.string().max(200) })
      .strict()
      .readonly(),
    z.array(SearchHitSchema).readonly(),
  ),
  /** Regenerates thumbnails, filmstrips and waveforms. */
  'media:regenerate': channel(MediaIdsRequest, Nothing),
  'media:reveal': channel(z.object({ mediaId: z.uuid() }).readonly(), Nothing),
  /** Shows a right-click menu at the pointer; answers the chosen item's id (null: dismissed). */
  'menu:context': channel(
    z.object({ items: ContextMenuSchema }).readonly(),
    z.object({ chosen: z.string().nullable() }).readonly(),
  ),
  'recipes:list': channel(Empty, z.array(StoredRecipeSchema).readonly()),
  /** Builds a recipe from an analysed reference (one slot per shot) and adds it to the project. */
  'recipes:fromReference': channel(
    z.object({ mediaId: z.uuid(), recipeId: z.uuid() }).readonly(),
    z.object({ recipeId: z.uuid() }).readonly(),
  ),
  /**
   * Generates a sequence from a recipe: its format, the music on A1 from its first beat, and a
   * range marker per slot on the beat grid (seconds when there's no music or no steady beat).
   */
  'recipes:generate': channel(
    z.object({ recipeId: z.uuid(), musicMediaId: z.uuid().nullable() }).readonly(),
    z.object({ sequenceId: z.uuid() }).readonly(),
  ),
  'templates:list': channel(Empty, z.array(StoredRecipeSchema).readonly()),
  'templates:save': channel(z.object({ recipe: RecipeSchema }).readonly(), StoredRecipeSchema),
  'templates:delete': channel(z.object({ id: z.uuid() }).readonly(), Nothing),
  /** Imports a .cube LUT into the project (the user picks the file); null if cancelled. */
  'luts:import': channel(Empty, LutInfoSchema.nullable()),
  'luts:list': channel(Empty, z.array(LutInfoSchema).readonly()),
  /** A LUT's values (RGB triples, red fastest) for the preview to compile into grades. */
  'luts:data': channel(
    z.object({ id: z.uuid() }).readonly(),
    z.object({ size: z.number().int(), values: z.array(z.number()).readonly() }).readonly(),
  ),
  /** The average look of part of a clip's picture (for matching a reference's look). */
  'colour:measure': channel(
    z
      .object({
        mediaId: z.uuid(),
        fromSeconds: z.number().min(0).max(86_400),
        durationSeconds: z.number().positive().max(600),
      })
      .readonly(),
    LookStatsSchema,
  ),
  /** The renderer's mask worker answering a `masks:process` request. */
  'masks:result': channel(
    z
      .object({
        requestId: z.uuid(),
        masks: z.array(z.instanceof(Uint8Array)).max(64).readonly(),
        landmarks: z.array(z.array(z.number()).length(99).readonly().nullable()).max(64).readonly(),
        error: z.string().max(500).nullable(),
      })
      .readonly(),
    Nothing,
  ),
  /** Reads an .srt the user picks into timed caption lines (null if they cancel). */
  'captions:read': channel(
    Empty,
    z
      .array(
        z
          .object({ start: z.number().min(0), end: z.number().min(0), text: z.string().max(500) })
          .readonly(),
      )
      .max(20_000)
      .readonly()
      .nullable(),
  ),
  /** Exports a sequence: the user picks where in a save dialog; null if they cancel. */
  'export:start': channel(
    z
      .object({
        sequenceId: z.uuid(),
        settings: ExportSettingsSchema,
        texts: z.array(TextFramesSchema).max(5000).readonly(),
      })
      .readonly(),
    z.object({ jobId: z.string() }).readonly().nullable(),
  ),
  /** Shows the last finished export in Finder. */
  'export:revealLast': channel(Empty, Nothing),
  /** Saved text styles, available in every project. */
  'text:listStyles': channel(Empty, z.array(SavedTextStyleSchema).readonly()),
  'text:saveStyle': channel(
    z.object({ name: z.string().trim().min(1).max(60), style: TextStyleSchema }).readonly(),
    SavedTextStyleSchema,
  ),
  'text:deleteStyle': channel(z.object({ id: z.uuid() }).readonly(), Nothing),
  /** Saved grades, available in every project. */
  'grades:list': channel(Empty, z.array(GradePresetSchema).readonly()),
  'grades:save': channel(
    z.object({ name: PresetNameSchema, colour: ColourParamsSchema }).readonly(),
    GradePresetSchema,
  ),
  'grades:delete': channel(z.object({ id: z.uuid() }).readonly(), Nothing),
  /** Tempo and beat grid (null until measured). */
  'media:rhythm': channel(z.object({ mediaId: z.uuid() }).readonly(), RhythmSchema.nullable()),
  /** Measures tempo and beats for items with sound. */
  'media:detectBeats': channel(MediaIdsRequest, Nothing),
  /** A reference's style profile (null until analysed). */
  'media:styleProfile': channel(
    z.object({ mediaId: z.uuid() }).readonly(),
    StyleProfileSchema.nullable(),
  ),

  'jobs:list': channel(Empty, z.array(JobSummarySchema).readonly()),
  'jobs:cancel': channel(z.object({ jobId: z.string() }).readonly(), Nothing),
} as const;

export type InvokeChannel = keyof typeof INVOKE_CHANNELS;
/** What the renderer sends (before validation). */
export type InvokeRequest<C extends InvokeChannel> = z.input<
  (typeof INVOKE_CHANNELS)[C]['request']
>;
/** What a main-process handler receives (after validation). */
export type ParsedInvokeRequest<C extends InvokeChannel> = z.output<
  (typeof INVOKE_CHANNELS)[C]['request']
>;
export type InvokeResponse<C extends InvokeChannel> = z.output<
  (typeof INVOKE_CHANNELS)[C]['response']
>;

/**
 * The same registry viewed through a mapped type. Indexing this with a generic channel `C` keeps
 * the schemas tied to `C` (indexing INVOKE_CHANNELS directly widens to a union of all channels).
 */
export const INVOKE_SCHEMAS: {
  readonly [C in InvokeChannel]: {
    readonly request: z.ZodType<ParsedInvokeRequest<C>>;
    readonly response: z.ZodType<InvokeResponse<C>>;
  };
} = INVOKE_CHANNELS;

export const MENU_ACTIONS = [
  'app.settings',
  'project.new',
  'project.open',
  'project.saveAs',
  'project.close',
  'edit.undo',
  'edit.redo',
  'media.importFiles',
  'media.importFolder',
  'media.importReference',
  'file.export',
  'file.clearExportCache',
] as const;
export const MenuActionSchema = z.enum(MENU_ACTIONS);
export type MenuAction = z.infer<typeof MenuActionSchema>;

/** Main → renderer pushes. */
export const EVENT_CHANNELS = {
  'project:changed': SnapshotOrNull,
  /** The open project's folder was moved or renamed outside the app, so it was closed. */
  'project:moved': z.object({ folder: z.string() }).readonly(),
  'library:changed': LibrarySnapshotSchema,
  'timeline:changed': TimelineSnapshotSchema,
  'recipes:changed': z.array(StoredRecipeSchema).readonly(),
  'jobs:changed': z.array(JobSummarySchema).readonly(),
  /** A clip's notes changed (e.g. new or edited shot descriptions). */
  'footage:notesChanged': z.object({ mediaId: z.uuid() }).readonly(),
  'assistant:changed': z.array(ProposalSchema).readonly(),
  /** The Claude Code connection opened, closed or was switched on or off. */
  'assistant:bridgeChanged': BridgeStatusSchema,
  'assistant:jobsChanged': z.array(PendingJobSchema).readonly(),
  /** A batch of frames for the renderer's person-mask worker (RGBA, width × height). */
  'masks:process': z
    .object({
      requestId: z.uuid(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      frames: z.array(z.instanceof(Uint8Array)).max(64).readonly(),
      timestampsMs: z.array(z.number()).max(64).readonly(),
    })
    .readonly(),
  'media:importFinished': ImportReportSchema,
  'menu:action': MenuActionSchema,
} as const;
export type EventChannel = keyof typeof EVENT_CHANNELS;
export type EventPayload<C extends EventChannel> = z.output<(typeof EVENT_CHANNELS)[C]>;

/** Mapped-type view of EVENT_CHANNELS (see INVOKE_SCHEMAS). */
export const EVENT_SCHEMAS: { readonly [C in EventChannel]: z.ZodType<EventPayload<C>> } =
  EVENT_CHANNELS;

/** Wire format for every invoke response: errors are values, never thrown across IPC. */
export const IpcErrorSchema = z
  .object({ code: z.enum(ERROR_CODES), message: z.string() })
  .readonly();
