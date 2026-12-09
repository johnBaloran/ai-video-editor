/**
 * IPC channel registry (docs/ARCHITECTURE.md §3). Every channel is declared once here; main
 * validates requests and preload validates responses against these schemas, and `window.api`
 * types are derived from them.
 */
import { z } from 'zod';

import { EditCommandSchema } from './commands/edit-command';
import { ERROR_CODES } from './errors';
import { FfmpegStatusSchema } from './ffmpeg';
import { ProjectSnapshotSchema, RecentProjectSchema } from './model/project';

const Empty = z.object({}).strict().readonly();
const Nothing = z.null();
const SnapshotOrNull = ProjectSnapshotSchema.nullable();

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

  'recents:list': channel(Empty, z.array(RecentProjectSchema).readonly()),
  'recents:remove': channel(z.object({ path: z.string().min(1) }).readonly(), Nothing),

  'edit:apply': channel(z.object({ command: EditCommandSchema }).readonly(), ProjectSnapshotSchema),
  'edit:undo': channel(Empty, ProjectSnapshotSchema),
  'edit:redo': channel(Empty, ProjectSnapshotSchema),

  'ffmpeg:getStatus': channel(Empty, FfmpegStatusSchema),
  /** Shows a folder picker; returns the refreshed status (unchanged if cancelled). */
  'ffmpeg:chooseDir': channel(Empty, FfmpegStatusSchema),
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
  'project.new',
  'project.open',
  'project.saveAs',
  'project.close',
  'edit.undo',
  'edit.redo',
] as const;
export const MenuActionSchema = z.enum(MENU_ACTIONS);
export type MenuAction = z.infer<typeof MenuActionSchema>;

/** Main → renderer pushes. */
export const EVENT_CHANNELS = {
  'project:changed': SnapshotOrNull,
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
