/**
 * Timeline model. Positions and durations are integer Frames at the
 * sequence rate; a clip's `sourceIn` is in source units — frames at the media's own rate, or
 * samples for audio-only media (see `sourceRate` in src/shared/timeline/media-facts.ts).
 */
import { PersonParamsSchema } from '../masks/person';
import { z } from 'zod';

import { ColourParamsSchema } from '../colour/grade';

import { toFrames } from '../brand';
import { RationalSchema } from '../time';

/** Ten hours at 120 fps — far beyond any real edit, small enough to keep arithmetic exact. */
export const MAX_TIMELINE_FRAMES = 10 * 3600 * 120;
/** Source units can be audio samples (48 kHz × 24 h). */
export const MAX_SOURCE_UNITS = 48_000 * 24 * 3600;

/** A non-negative frame position or duration. */
export const FramesSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_TIMELINE_FRAMES)
  .transform((value) => toFrames(value));

/** A signed frame offset (moves and trims). */
export const FrameDeltaSchema = z
  .number()
  .int()
  .min(-MAX_TIMELINE_FRAMES)
  .max(MAX_TIMELINE_FRAMES)
  .transform((value) => toFrames(value));

export const SourceUnitsSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_SOURCE_UNITS)
  .transform((value) => toFrames(value));

export const TRACK_KINDS = ['video', 'audio'] as const;
export const TrackKindSchema = z.enum(TRACK_KINDS);
export type TrackKind = z.infer<typeof TrackKindSchema>;

export const SequenceNameSchema = z.string().trim().min(1).max(200);
export const TrackNameSchema = z.string().trim().min(1, 'Track names cannot be empty').max(100);

export const SequenceSchema = z
  .object({
    id: z.uuid(),
    name: SequenceNameSchema,
    frameRate: RationalSchema,
    width: z.number().int().positive().max(16_384),
    height: z.number().int().positive().max(16_384),
    sampleRate: z.literal(48_000),
    createdAt: z.iso.datetime(),
  })
  .readonly();
export type Sequence = z.infer<typeof SequenceSchema>;

export const TrackSchema = z
  .object({
    id: z.uuid(),
    sequenceId: z.uuid(),
    kind: TrackKindSchema,
    /** Order within its kind: 0 is V1 / A1. Contiguous from 0. */
    index: z.number().int().min(0).max(999),
    name: TrackNameSchema,
    locked: z.boolean(),
    /** Video tracks: not shown in preview/export. */
    hidden: z.boolean(),
    /** Audio tracks: not heard in preview/export. */
    muted: z.boolean(),
  })
  .readonly();
export type Track = z.infer<typeof TrackSchema>;

/**
 * How a clip's picture sits in the sequence frame. scale 1 = the whole picture fitted inside the
 * frame; x and y move its centre by fractions of the frame's width and height. Absent = identity.
 */
export const TransformSchema = z
  .object({
    scale: z.number().min(0.05).max(20),
    x: z.number().min(-3).max(3),
    y: z.number().min(-3).max(3),
  })
  .readonly();
export type Transform = z.infer<typeof TransformSchema>;
export const IDENTITY_TRANSFORM: Transform = { scale: 1, x: 0, y: 0 };

/**
 * Transitions into a clip from the one just before it on the same track, centred on the cut.
 * Picture: dissolve, dips, and reel presets (flash, zoom, blocks). Sound: crossfade.
 */
export const VIDEO_TRANSITIONS = [
  'dissolve',
  'dipBlack',
  'dipWhite',
  'flash',
  'zoom',
  'blocks',
] as const;
export const TRANSITION_KINDS = [...VIDEO_TRANSITIONS, 'crossfade'] as const;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];
/** Longest transition, in sequence frames (4 s at 30 fps). */
export const MAX_TRANSITION_FRAMES = 120;
export const TransitionSchema = z
  .object({
    kind: z.enum(TRANSITION_KINDS),
    /** Sequence frames, centred on the cut: half before it, half after. */
    duration: FramesSchema.refine(
      (value) => value >= 2 && value <= MAX_TRANSITION_FRAMES,
      'Transitions are 2–120 frames long',
    ),
  })
  .readonly();
export type Transition = z.infer<typeof TransitionSchema>;

/** Slowest and fastest playback speeds (what the preview's media elements can play smoothly). */
export const MIN_SPEED = 0.1;
export const MAX_SPEED = 8;
export const SPEED_EASES = ['linear', 'smooth'] as const;
/**
 * Playback speed over a clip: keyframes at sequence-frame offsets into the clip (the first at 0),
 * joined linearly or with an ease in and out. One keyframe = a constant speed.
 */
export const SpeedSchema = z
  .object({
    keys: z
      .array(
        z
          .object({
            frame: FramesSchema,
            speed: z.number().min(MIN_SPEED).max(MAX_SPEED),
          })
          .readonly(),
      )
      .min(1)
      .max(32)
      .readonly()
      .refine((keys) => keys[0]?.frame === 0, 'The first speed keyframe is at the clip start')
      .refine(
        (keys) =>
          keys.every((key, index) => index === 0 || key.frame > (keys[index - 1]?.frame ?? 0)),
        'Speed keyframes must be in order',
      ),
    ease: z.enum(SPEED_EASES),
  })
  .readonly();
export type Speed = z.infer<typeof SpeedSchema>;

/** Short animated looks placed at a moment in a clip (reel staples). */
export const EFFECT_KINDS = ['zoomPunch', 'shake', 'flash', 'blurIn'] as const;
export type EffectKind = (typeof EFFECT_KINDS)[number];
export const EffectSchema = z
  .object({
    kind: z.enum(EFFECT_KINDS),
    /** Sequence frames from the clip's start. */
    at: FramesSchema,
    duration: FramesSchema.refine((value) => value >= 1 && value <= 300, '1–300 frames'),
    /** Strength, 0–1. */
    amount: z.number().min(0).max(1),
  })
  .readonly();
export type Effect = z.infer<typeof EffectSchema>;

const Db = (min: number, max: number): z.ZodNumber => z.number().min(min).max(max);

/** A sound clip's mix: level, fades, level keyframes, tone, clean-up and ducking. */
export const AudioParamsSchema = z
  .object({
    /** Clip level in dB (0 = as recorded). */
    gainDb: Db(-60, 12),
    /** Fade in/out lengths in sequence frames. */
    fadeIn: FramesSchema,
    fadeOut: FramesSchema,
    /** Level keyframes (dB, added to gainDb) at frame offsets into the clip, in order. */
    keys: z
      .array(z.object({ frame: FramesSchema, gainDb: Db(-60, 12) }).readonly())
      .max(64)
      .readonly(),
    /** Three-band EQ in dB: low shelf 120 Hz, peak 1 kHz, high shelf 8 kHz. */
    eq: z.object({ low: Db(-12, 12), mid: Db(-12, 12), high: Db(-12, 12) }).readonly(),
    /** Background-noise reduction (FFmpeg afftdn; previewed from a cleaned copy). */
    denoise: z.boolean(),
    /** How far to lower this clip while other tracks have sound (dB, 0 = off): music under voice. */
    duckDb: Db(0, 24),
  })
  .readonly();
export type AudioParams = z.infer<typeof AudioParamsSchema>;

export const NEUTRAL_AUDIO: AudioParams = {
  gainDb: 0,
  fadeIn: toFrames(0),
  fadeOut: toFrames(0),
  keys: [],
  eq: { low: 0, mid: 0, high: 0 },
  denoise: false,
  duckDb: 0,
};

export const ClipSchema = z
  .object({
    id: z.uuid(),
    trackId: z.uuid(),
    mediaId: z.uuid(),
    /** Timeline position (sequence frames). */
    start: FramesSchema,
    /** Length on the timeline (sequence frames, ≥ 1). */
    duration: FramesSchema.refine((value) => value >= 1, 'Clips must be at least one frame long'),
    /** First source unit used (media frames, or samples for audio-only media). */
    sourceIn: SourceUnitsSchema,
    /** Clips sharing a link id move, trim, split and delete together (e.g. a clip's picture and sound). */
    linkId: z.uuid().nullable(),
    /** Picture placement (video clips); absent means fitted and centred. */
    transform: TransformSchema.optional(),
    /** Colour grade (video clips); absent means ungraded. */
    colour: ColourParamsSchema.optional(),
    /** 0 (invisible) – 1; absent means fully opaque. Lower tracks show through. */
    opacity: z.number().min(0).max(1).optional(),
    /** The transition into this clip from the previous one on its track; absent = a cut. */
    transition: TransitionSchema.optional(),
    /** Playback speed (constant or ramped); absent = normal speed. */
    speed: SpeedSchema.optional(),
    /** Animated effects, in time order; absent = none. */
    effects: z.array(EffectSchema).min(1).max(64).readonly().optional(),
    /** The sound mix (sound clips only); absent = as recorded. */
    audio: AudioParamsSchema.optional(),
    /** What to do with the person mask (video clips); absent = nothing. */
    person: PersonParamsSchema.optional(),
  })
  .readonly();
export type Clip = z.infer<typeof ClipSchema>;

export const MARKER_COLOURS = ['amber', 'sky', 'emerald', 'rose', 'violet'] as const;
export const MarkerColourSchema = z.enum(MARKER_COLOURS);
export type MarkerColour = z.infer<typeof MarkerColourSchema>;
export const MarkerNoteSchema = z.string().max(2000);

/** A point (duration 0) or a range on a sequence, with a note. */
export const MarkerSchema = z
  .object({
    id: z.uuid(),
    sequenceId: z.uuid(),
    start: FramesSchema,
    /** 0 for a point marker. */
    duration: FramesSchema,
    note: MarkerNoteSchema,
    colour: MarkerColourSchema,
  })
  .readonly();
export type Marker = z.infer<typeof MarkerSchema>;

// --- text -----------------------------------------------------------------------------------

const Fraction = z.number().min(-1).max(2);
const Colour = z.string().regex(/^#[0-9a-f]{6}$/i, 'A colour like #ffcc00');

/** How text looks. Sizes and positions are fractions of the frame, so they survive resizing. */
export const TextStyleSchema = z
  .object({
    font: z.string().min(1).max(80),
    /** Text height as a fraction of the frame height. */
    size: z.number().min(0.01).max(0.5),
    weight: z.union([z.literal(400), z.literal(600), z.literal(700), z.literal(900)]),
    italic: z.boolean(),
    colour: Colour,
    /** Outline around the letters (0 = none), as a fraction of the text size. */
    outline: z.number().min(0).max(0.3),
    outlineColour: Colour,
    /** A box behind the text (opacity 0 = none). */
    box: Colour,
    boxOpacity: z.number().min(0).max(1),
    shadow: z.boolean(),
    align: z.enum(['left', 'center', 'right']),
    /** Where the text block's centre sits, as fractions of the frame. */
    x: Fraction,
    y: Fraction,
    /** Lines wrap at this fraction of the frame width. */
    maxWidth: z.number().min(0.1).max(1),
    uppercase: z.boolean(),
  })
  .readonly();
export type TextStyle = z.infer<typeof TextStyleSchema>;

export const TEXT_ANIMATIONS_IN = ['none', 'fade', 'slide', 'pop', 'typewriter'] as const;
export const TEXT_ANIMATIONS_OUT = ['none', 'fade', 'slide', 'pop'] as const;

const PointSchema = z.object({ x: Fraction, y: Fraction }).readonly();
/** Corner-pin: where the text's four corners go (TL, TR, BR, BL), at a frame of the item. */
export const CornerKeySchema = z
  .object({
    frame: FramesSchema,
    corners: z.tuple([PointSchema, PointSchema, PointSchema, PointSchema]).readonly(),
  })
  .readonly();
export type CornerKey = z.infer<typeof CornerKeySchema>;

export const TextItemSchema = z
  .object({
    id: z.uuid(),
    sequenceId: z.uuid(),
    /** A video track: text sits in its layer order. */
    trackId: z.uuid(),
    start: FramesSchema,
    duration: FramesSchema.refine((value) => value >= 1, 'At least one frame'),
    content: z.string().min(1).max(500),
    style: TextStyleSchema,
    animation: z
      .object({
        in: z.enum(TEXT_ANIMATIONS_IN),
        out: z.enum(TEXT_ANIMATIONS_OUT),
        /** Frames each animation takes. */
        frames: FramesSchema.refine((value) => value >= 1 && value <= 120, '1–120 frames'),
      })
      .readonly(),
    /** Corner-pin keyframes (in order); null = drawn flat. */
    corners: z.array(CornerKeySchema).min(1).max(64).readonly().nullable(),
  })
  .readonly();
export type TextItem = z.infer<typeof TextItemSchema>;

export const SequenceTimelineSchema = z
  .object({
    sequence: SequenceSchema,
    tracks: z.array(TrackSchema).readonly(),
    clips: z.array(ClipSchema).readonly(),
    markers: z.array(MarkerSchema).readonly(),
    texts: z.array(TextItemSchema).readonly(),
  })
  .readonly();
/** One sequence with everything on it — the unit timeline commands operate on. */
export type SequenceTimeline = z.infer<typeof SequenceTimelineSchema>;

export const TimelineSnapshotSchema = z
  .object({ sequences: z.array(SequenceTimelineSchema).readonly() })
  .readonly();
export type TimelineSnapshot = z.infer<typeof TimelineSnapshotSchema>;

/** Tracks every new sequence starts with. */
export const DEFAULT_TRACKS: readonly { readonly kind: TrackKind; readonly name: string }[] = [
  { kind: 'video', name: 'V1' },
  { kind: 'video', name: 'V2' },
  { kind: 'audio', name: 'A1' },
  { kind: 'audio', name: 'A2' },
];
