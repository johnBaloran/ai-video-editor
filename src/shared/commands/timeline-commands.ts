/**
 * Timeline edit commands. Behaviour is implemented once, as pure functions, in
 * src/shared/timeline/edit.ts. Commands that create clips or links carry a pool of fresh ids
 * (`newIds`) and use them in a deterministic order, so redo rebuilds identical records.
 */
import { PersonParamsSchema } from '../masks/person';
import { z } from 'zod';

import { ColourParamsSchema } from '../colour/grade';

import { FRAME_RATES, RationalSchema, rationalEquals } from '../time';
import {
  ClipSchema,
  FrameDeltaSchema,
  FramesSchema,
  MarkerColourSchema,
  MarkerNoteSchema,
  MarkerSchema,
  SequenceNameSchema,
  SequenceSchema,
  SourceUnitsSchema,
  TrackKindSchema,
  TrackNameSchema,
  TextItemSchema,
  TrackSchema,
  TransformSchema,
  TransitionSchema,
  SpeedSchema,
  EffectSchema,
  AudioParamsSchema,
} from '../model/timeline';
import { TimelinePatchSchema } from '../timeline/patch';

const MAX_CLIPS = 10_000;
const ClipIds = z.array(z.uuid()).min(1).max(MAX_CLIPS).readonly();
const NewIds = z
  .array(z.uuid())
  .max(MAX_CLIPS * 4)
  .readonly();
const TrackOffset = z.number().int().min(-100).max(100);

export const AddClipsCommandSchema = z
  .object({
    type: z.literal('timeline.addClips'),
    sequenceId: z.uuid(),
    /** insert pushes later clips along; overwrite replaces whatever is underneath. */
    mode: z.enum(['insert', 'overwrite']),
    at: FramesSchema,
    /** Placed back to back from `at`. */
    items: z
      .array(
        z
          .object({
            mediaId: z.uuid(),
            sourceIn: SourceUnitsSchema,
            /** Exclusive. */
            sourceOut: SourceUnitsSchema,
            /** Where the picture goes (null: leave it out). */
            videoTrackId: z.uuid().nullable(),
            /** Where the sound goes (null: leave it out). */
            audioTrackId: z.uuid().nullable(),
          })
          .readonly(),
      )
      .min(1)
      .max(500)
      .readonly(),
    newIds: NewIds,
  })
  .readonly();

/**
 * Places clips at exact ranges, overwriting what's there — how recipe slots are filled
 *. Each placement uses the stream its track plays (picture on video tracks), unlinked.
 */
export const PlaceClipsCommandSchema = z
  .object({
    type: z.literal('timeline.place'),
    sequenceId: z.uuid(),
    placements: z
      .array(
        z
          .object({
            mediaId: z.uuid(),
            trackId: z.uuid(),
            at: FramesSchema,
            duration: FramesSchema.refine((value) => value >= 1, 'At least one frame'),
            sourceIn: SourceUnitsSchema,
            /** Picture placement, e.g. fill the frame when the clip's shape differs. */
            transform: TransformSchema.optional(),
          })
          .readonly(),
      )
      .min(1)
      .max(500)
      .readonly(),
    newIds: NewIds,
  })
  .readonly();

/** Sets where clips' pictures sit in the frame (null resets to fitted and centred). */
export const TransformClipsCommandSchema = z
  .object({
    type: z.literal('clip.transform'),
    sequenceId: z.uuid(),
    clipIds: ClipIds,
    transform: TransformSchema.nullable(),
  })
  .readonly();

/** Sets clips' colour grade (null resets to ungraded). */
export const GradeClipsCommandSchema = z
  .object({
    type: z.literal('clip.colour'),
    sequenceId: z.uuid(),
    clipIds: ClipIds,
    colour: ColourParamsSchema.nullable(),
  })
  .readonly();

/** Sets clips' opacity (null resets to fully opaque). */
export const OpacityClipsCommandSchema = z
  .object({
    type: z.literal('clip.opacity'),
    sequenceId: z.uuid(),
    clipIds: ClipIds,
    opacity: z.number().min(0).max(1).nullable(),
  })
  .readonly();

/** Sets (or, with null, removes) the transition into each clip from the one before it. */
export const TransitionClipsCommandSchema = z
  .object({
    type: z.literal('clip.transition'),
    sequenceId: z.uuid(),
    items: z
      .array(z.object({ clipId: z.uuid(), transition: TransitionSchema.nullable() }).readonly())
      .min(1)
      .max(1000)
      .readonly(),
  })
  .readonly();

/**
 * Sets clips' speed (null = normal). `keepSource` plays the same footage in a new length (a
 * constant 200% halves the clip); otherwise the length stays and more or less footage plays.
 */
export const SpeedClipsCommandSchema = z
  .object({
    type: z.literal('clip.speed'),
    sequenceId: z.uuid(),
    clipIds: ClipIds,
    speed: SpeedSchema.nullable(),
    keepSource: z.boolean(),
  })
  .readonly();

/** Replaces a clip's animated effects (null = none). */
export const EffectsClipCommandSchema = z
  .object({
    type: z.literal('clip.effects'),
    sequenceId: z.uuid(),
    clipId: z.uuid(),
    effects: z.array(EffectSchema).min(1).max(64).readonly().nullable(),
  })
  .readonly();

/** Sets sound clips' mix (null = as recorded). */
export const AudioClipsCommandSchema = z
  .object({
    type: z.literal('clip.audio'),
    sequenceId: z.uuid(),
    clipIds: ClipIds,
    audio: AudioParamsSchema.nullable(),
  })
  .readonly();

/** Sets video clips' person-mask use (null = none). */
export const PersonClipsCommandSchema = z
  .object({
    type: z.literal('clip.person'),
    sequenceId: z.uuid(),
    clipIds: ClipIds,
    person: PersonParamsSchema.nullable(),
  })
  .readonly();

/** Adds text items (titles, or a whole caption file at once). */
export const AddTextCommandSchema = z
  .object({
    type: z.literal('text.add'),
    sequenceId: z.uuid(),
    items: z.array(TextItemSchema).min(1).max(5000).readonly(),
  })
  .readonly();

/** Replaces one text item (its words, style, timing, animation or corners). */
export const UpdateTextCommandSchema = z
  .object({ type: z.literal('text.update'), sequenceId: z.uuid(), item: TextItemSchema })
  .readonly();

export const RemoveTextCommandSchema = z
  .object({
    type: z.literal('text.remove'),
    sequenceId: z.uuid(),
    textIds: z.array(z.uuid()).min(1).max(5000).readonly(),
  })
  .readonly();

export const MoveClipsCommandSchema = z
  .object({
    type: z.literal('timeline.move'),
    sequenceId: z.uuid(),
    /** Linked clips come along automatically. */
    clipIds: ClipIds,
    delta: FrameDeltaSchema,
    /** Tracks to move up (+) or down (−), per kind. Moved clips overwrite what's at the destination. */
    trackOffset: z.object({ video: TrackOffset, audio: TrackOffset }).readonly(),
    newIds: NewIds,
  })
  .readonly();

export const TrimClipCommandSchema = z
  .object({
    type: z.literal('timeline.trim'),
    sequenceId: z.uuid(),
    /** Linked clips are trimmed by the same amount. */
    clipId: z.uuid(),
    edge: z.enum(['start', 'end']),
    /** Positive moves the edge later; negative earlier. */
    delta: FrameDeltaSchema,
    /** Ripple: later clips shift to follow the change instead of leaving or closing a gap. */
    ripple: z.boolean(),
  })
  .readonly();

/**
 * Roll: moves the cut between a clip and the one butted against it (at `edge`) by `delta`
 * frames — one gets longer, the other shorter, the total stays the same. Linked clips roll too.
 */
export const RollCommandSchema = z
  .object({
    type: z.literal('timeline.roll'),
    sequenceId: z.uuid(),
    clipId: z.uuid(),
    edge: z.enum(['start', 'end']),
    delta: FrameDeltaSchema,
  })
  .readonly();

/**
 * Slip: changes which part of the media a clip plays by `delta` sequence frames of source
 * (positive = later footage), keeping its position and length. Linked clips slip too.
 */
export const SlipCommandSchema = z
  .object({
    type: z.literal('timeline.slip'),
    sequenceId: z.uuid(),
    clipId: z.uuid(),
    delta: FrameDeltaSchema,
  })
  .readonly();

export const SplitClipsCommandSchema = z
  .object({
    type: z.literal('timeline.split'),
    sequenceId: z.uuid(),
    at: FramesSchema,
    /** Each must span `at`. Linked clips that also span it are split too (unless `linked` is false). */
    clipIds: ClipIds,
    newIds: NewIds,
    /**
     * False: split only the named clips, not their linked partners (cutting picture or sound
     * alone); the right halves are then unlinked. Absent: true.
     */
    linked: z.boolean().optional(),
  })
  .readonly();

/**
 * Removes ranges (sequence frames) from a clip and its linked clips, closing each gap — e.g. the
 * pauses and "um"s of a transcript rough cut — as one edit.
 */
export const CutRangesCommandSchema = z
  .object({
    type: z.literal('timeline.cutRanges'),
    sequenceId: z.uuid(),
    clipId: z.uuid(),
    ranges: z
      .array(
        z
          .object({ start: FramesSchema, end: FramesSchema })
          .readonly()
          .refine((range) => range.end > range.start, 'A range must be at least one frame'),
      )
      .min(1)
      .max(2_000)
      .readonly(),
    newIds: NewIds,
  })
  .readonly();

export const DeleteClipsCommandSchema = z
  .object({
    type: z.literal('timeline.delete'),
    sequenceId: z.uuid(),
    /** Linked clips are deleted too. */
    clipIds: ClipIds,
    /** Ripple: close the gap by pulling later clips back. */
    ripple: z.boolean(),
  })
  .readonly();

export const SetLinkCommandSchema = z
  .object({
    type: z.literal('timeline.setLink'),
    sequenceId: z.uuid(),
    clipIds: ClipIds,
    /** A fresh id links the clips together; null unlinks them. */
    linkId: z.uuid().nullable(),
  })
  .readonly();

export const AddTrackCommandSchema = z
  .object({
    type: z.literal('track.add'),
    sequenceId: z.uuid(),
    trackId: z.uuid(),
    kind: TrackKindSchema,
    /** Position within its kind (0 = bottom video / top audio). */
    index: z.number().int().min(0).max(999),
    name: TrackNameSchema,
  })
  .readonly();

export const RemoveTrackCommandSchema = z
  .object({ type: z.literal('track.remove'), sequenceId: z.uuid(), trackId: z.uuid() })
  .readonly();

export const UpdateTrackCommandSchema = z
  .object({
    type: z.literal('track.update'),
    sequenceId: z.uuid(),
    trackId: z.uuid(),
    name: TrackNameSchema.optional(),
    locked: z.boolean().optional(),
    hidden: z.boolean().optional(),
    muted: z.boolean().optional(),
  })
  .readonly();

/** One of the supported project frame rates . */
export const SequenceFrameRateSchema = RationalSchema.refine(
  (rate) => Object.values(FRAME_RATES).some((supported) => rationalEquals(rate, supported)),
  'Choose one of the supported frame rates',
);

/** Encoders need even sizes; 16–8192 px covers phones to 8K. */
const Dimension = z
  .number()
  .int()
  .min(16)
  .max(8192)
  .refine((value) => value % 2 === 0, 'Width and height must be even numbers');

export const CreateSequenceCommandSchema = z
  .object({
    type: z.literal('sequence.create'),
    sequenceId: z.uuid(),
    name: SequenceNameSchema,
    frameRate: SequenceFrameRateSchema,
    width: Dimension,
    height: Dimension,
    /** Ids for its starting tracks V1, V2, A1, A2 (in that order), so redo rebuilds them exactly. */
    trackIds: z.array(z.uuid()).length(4).readonly(),
  })
  .readonly();

export const UpdateSequenceCommandSchema = z
  .object({
    type: z.literal('sequence.update'),
    sequenceId: z.uuid(),
    name: SequenceNameSchema.optional(),
    /** Only while the sequence is empty (clip positions are counted in its frames). */
    frameRate: SequenceFrameRateSchema.optional(),
    width: Dimension.optional(),
    height: Dimension.optional(),
  })
  .readonly();

export const DeleteSequenceCommandSchema = z
  .object({ type: z.literal('sequence.delete'), sequenceId: z.uuid() })
  .readonly();

/** Internal inverse of sequence.delete: puts a sequence back with its tracks and clips. */
export const RestoreSequenceCommandSchema = z
  .object({
    type: z.literal('sequence.restore'),
    sequence: SequenceSchema,
    tracks: z.array(TrackSchema).max(1000).readonly(),
    clips: z.array(ClipSchema).max(100_000).readonly(),
    markers: z.array(MarkerSchema).max(100_000).readonly(),
    /** Absent in history saved before text existed. */
    texts: z.array(TextItemSchema).max(100_000).readonly().default([]),
  })
  .readonly();

/**
 * A whole new sequence built from a recipe — planned in main and applied as one edit,
 * carrying every record so redo rebuilds it exactly. Never accepted from the renderer.
 */
export const GenerateSequenceCommandSchema = z
  .object({
    type: z.literal('sequence.generate'),
    sequence: SequenceSchema,
    tracks: z.array(TrackSchema).max(1000).readonly(),
    clips: z.array(ClipSchema).max(100_000).readonly(),
    markers: z.array(MarkerSchema).max(100_000).readonly(),
    /** Absent in history saved before text existed. */
    texts: z.array(TextItemSchema).max(100_000).readonly().default([]),
  })
  .readonly();

/** Sequence commands the renderer may send. */
export const USER_SEQUENCE_COMMAND_SCHEMAS = [
  CreateSequenceCommandSchema,
  UpdateSequenceCommandSchema,
  DeleteSequenceCommandSchema,
] as const;

export const AddMarkerCommandSchema = z
  .object({
    type: z.literal('marker.add'),
    sequenceId: z.uuid(),
    markerId: z.uuid(),
    start: FramesSchema,
    /** 0 for a point marker. */
    duration: FramesSchema,
    note: MarkerNoteSchema,
    colour: MarkerColourSchema,
  })
  .readonly();

export const UpdateMarkerCommandSchema = z
  .object({
    type: z.literal('marker.update'),
    sequenceId: z.uuid(),
    markerId: z.uuid(),
    start: FramesSchema.optional(),
    duration: FramesSchema.optional(),
    note: MarkerNoteSchema.optional(),
    colour: MarkerColourSchema.optional(),
  })
  .readonly();

export const RemoveMarkersCommandSchema = z
  .object({
    type: z.literal('marker.remove'),
    sequenceId: z.uuid(),
    markerIds: z.array(z.uuid()).min(1).max(10_000).readonly(),
  })
  .readonly();

/** Internal inverse of every timeline command. Never accepted from the renderer. */
export const RestoreTimelineCommandSchema = z
  .object({
    type: z.literal('timeline.restore'),
    sequenceId: z.uuid(),
    patch: TimelinePatchSchema,
  })
  .readonly();

/** Timeline commands the renderer may send. */
export const USER_TIMELINE_COMMAND_SCHEMAS = [
  AddClipsCommandSchema,
  PlaceClipsCommandSchema,
  TransformClipsCommandSchema,
  GradeClipsCommandSchema,
  OpacityClipsCommandSchema,
  TransitionClipsCommandSchema,
  SpeedClipsCommandSchema,
  EffectsClipCommandSchema,
  AudioClipsCommandSchema,
  PersonClipsCommandSchema,
  AddTextCommandSchema,
  UpdateTextCommandSchema,
  RemoveTextCommandSchema,
  MoveClipsCommandSchema,
  TrimClipCommandSchema,
  RollCommandSchema,
  SlipCommandSchema,
  SplitClipsCommandSchema,
  CutRangesCommandSchema,
  DeleteClipsCommandSchema,
  SetLinkCommandSchema,
  AddTrackCommandSchema,
  RemoveTrackCommandSchema,
  UpdateTrackCommandSchema,
  AddMarkerCommandSchema,
  UpdateMarkerCommandSchema,
  RemoveMarkersCommandSchema,
] as const;

export const TimelineCommandSchema = z.discriminatedUnion('type', [
  ...USER_TIMELINE_COMMAND_SCHEMAS,
  RestoreTimelineCommandSchema,
]);
export type TimelineCommand = z.infer<typeof TimelineCommandSchema>;
export type TimelineCommandType = TimelineCommand['type'];
export type TimelineCommandOf<T extends TimelineCommandType> = Extract<
  TimelineCommand,
  { type: T }
>;
