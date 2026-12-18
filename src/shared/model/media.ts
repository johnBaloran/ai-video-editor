/**
 * Media library model. MediaInfo is normalised from FFprobe at import; the
 * raw probe output is kept in the database for later phases (colour management, etc.).
 */
import { TranscriptionLanguageSchema } from '../transcription';
import { z } from 'zod';

import { RationalSchema } from '../time';

export const MEDIA_KINDS = ['video', 'audio', 'image'] as const;
export const MediaKindSchema = z.enum(MEDIA_KINDS);
export type MediaKind = z.infer<typeof MediaKindSchema>;

export const VideoInfoSchema = z
  .object({
    codec: z.string(),
    profile: z.string().nullable(),
    /** Coded size, before rotation. */
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    /** Display rotation in degrees (0, 90, 180, 270), from the display matrix. */
    rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    frameRate: RationalSchema,
    /** True when r_frame_rate and avg_frame_rate disagree (phone/action-cam VFR). */
    variableFrameRate: z.boolean(),
    pixelFormat: z.string().nullable(),
    bitDepth: z.number().int().positive().nullable(),
    colorSpace: z.string().nullable(),
    colorTransfer: z.string().nullable(),
    colorPrimaries: z.string().nullable(),
    colorRange: z.string().nullable(),
    /** HLG or PQ transfer. */
    hdr: z.boolean(),
  })
  .readonly();
export type VideoInfo = z.infer<typeof VideoInfoSchema>;

export const AudioInfoSchema = z
  .object({
    codec: z.string(),
    sampleRate: z.number().int().positive(),
    channels: z.number().int().positive(),
    channelLayout: z.string().nullable(),
  })
  .readonly();
export type AudioInfo = z.infer<typeof AudioInfoSchema>;

export const MediaInfoSchema = z
  .object({
    container: z.string(),
    /** Exact integer microseconds (parsed from FFprobe's decimal string, never via float). */
    durationUs: z.number().int().nonnegative(),
    bitRate: z.number().int().nonnegative().nullable(),
    video: VideoInfoSchema.nullable(),
    audio: AudioInfoSchema.nullable(),
  })
  .readonly();
export type MediaInfo = z.infer<typeof MediaInfoSchema>;

export const MEDIA_STATUSES = ['online', 'missing'] as const;

/**
 * Footage can be edited. A reference (e.g. a reel whose style you want to rebuild) is read-only:
 * viewed, analysed and compared, but never placed on a timeline, so it never reaches an export
 *. Set at import and never changed.
 */
export const MEDIA_ROLES = ['footage', 'reference'] as const;
export const MediaRoleSchema = z.enum(MEDIA_ROLES);
export type MediaRole = z.infer<typeof MediaRoleSchema>;

/** Frames in each filmstrip sprite (generated in main, sliced for hover-scrub in the renderer). */
export const FILMSTRIP_FRAMES = 10;

/** `analysis` (references only): the style profile, with a contact sheet as its file. */
/** `denoised` is a noise-reduced copy of the sound, made when a clip asks for it. */
/** `mask` is the person mask and body pose for every frame, made when asked for. */
/** `transcript` is every spoken word with its time (whisper.cpp, on this Mac). */
/** `shots` is footage analysis: shots, scores, movement and wipes (JSON + a key-frame sheet). */
export const DERIVED_KINDS = [
  'thumbnail',
  'filmstrip',
  'waveform',
  'proxy',
  'analysis',
  'denoised',
  'mask',
  'shots',
  'transcript',
] as const;
export const DerivedKindSchema = z.enum(DERIVED_KINDS);
export type DerivedKind = z.infer<typeof DerivedKindSchema>;

export const DERIVED_STATUSES = ['pending', 'ready', 'failed'] as const;
export const DerivedAssetSchema = z
  .object({
    status: z.enum(DERIVED_STATUSES),
    /** Changes whenever the asset is regenerated; used to cache-bust URLs. */
    version: z.string(),
    error: z.string().nullable(),
  })
  .readonly();
export type DerivedAsset = z.infer<typeof DerivedAssetSchema>;

export const MediaItemSchema = z
  .object({
    id: z.uuid(),
    path: z.string().min(1),
    fileName: z.string(),
    folder: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    kind: MediaKindSchema,
    status: z.enum(MEDIA_STATUSES),
    info: MediaInfoSchema,
    recordedAt: z.iso.datetime().nullable(),
    importedAt: z.iso.datetime(),
    favourite: z.boolean(),
    role: MediaRoleSchema,
    /** The language it's spoken in, for transcription. */
    language: TranscriptionLanguageSchema,
    /** A name given in the app, shown instead of the file name (null: the file name). */
    displayName: z.string().nullable(),
    tags: z.array(z.string()).readonly(),
    /** Whether the source likely needs a proxy to play in the preview (unsupported codec or VFR). */
    proxyRecommended: z.boolean(),
    /** Tempo from the beat tracker, once measured (music and references measure automatically). */
    tempo: z.object({ bpm: z.number().nullable(), analysedAt: z.string() }).readonly().nullable(),
    derived: z.partialRecord(DerivedKindSchema, DerivedAssetSchema),
  })
  .readonly();
export type MediaItem = z.infer<typeof MediaItemSchema>;

export const CollectionSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    mediaIds: z.array(z.uuid()).readonly(),
  })
  .readonly();
export type Collection = z.infer<typeof CollectionSchema>;

/** Everything stored about one media item — used to restore it exactly (undo of remove). */
export const MediaRecordSchema = z
  .object({
    id: z.uuid(),
    path: z.string().min(1),
    fileName: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    mtimeMs: z.number().int(),
    contentHash: z.string(),
    kind: MediaKindSchema,
    status: z.enum(MEDIA_STATUSES),
    info: MediaInfoSchema,
    probeJson: z.string(),
    recordedAt: z.string().nullable(),
    importedAt: z.string(),
    favourite: z.boolean(),
    role: MediaRoleSchema,
    /** Absent in records saved before languages existed. */
    language: TranscriptionLanguageSchema.default('auto'),
    /** Absent in records saved before display names existed. */
    displayName: z.string().nullable().default(null),
  })
  .readonly();
export type MediaRecord = z.infer<typeof MediaRecordSchema>;

export const LibrarySnapshotSchema = z
  .object({
    media: z.array(MediaItemSchema).readonly(),
    collections: z.array(CollectionSchema).readonly(),
  })
  .readonly();
export type LibrarySnapshot = z.infer<typeof LibrarySnapshotSchema>;

export const TagSchema = z
  .string()
  .trim()
  .min(1, 'Tags cannot be empty')
  .max(64, 'Tags must be 64 characters or fewer');

export const CollectionNameSchema = z
  .string()
  .trim()
  .min(1, 'Collection name cannot be empty')
  .max(100, 'Collection name must be 100 characters or fewer');

export const DisplayNameSchema = z.string().trim().min(1, 'Type a name').max(200);

/** What the app calls an item: the name given to it, or its file name. */
export function mediaName(item: {
  readonly displayName: string | null;
  readonly fileName: string;
}): string {
  return item.displayName ?? item.fileName;
}

/** Display size after applying rotation (a 1920×1080 clip rotated 90° displays as 1080×1920). */
export function displaySize(video: VideoInfo): { readonly width: number; readonly height: number } {
  return video.rotation === 90 || video.rotation === 270
    ? { width: video.height, height: video.width }
    : { width: video.width, height: video.height };
}

/** A still image: a single picture with no duration (it can be held on a timeline for any length). */
export function isStill(info: MediaInfo): boolean {
  return info.video !== null && info.audio === null && info.durationUs === 0;
}
