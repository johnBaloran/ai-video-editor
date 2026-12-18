/**
 * Builds timeline commands from UI gestures and previews them with the same pure edit code the
 * main process runs, so a drag shows exactly what dropping will do. No DOM here.
 */
import { toFrames } from '../../../../shared/brand';
import type {
  TimelineCommand,
  TimelineCommandOf,
} from '../../../../shared/commands/timeline-commands';
import { displaySize } from '../../../../shared/model/media';
import type { MediaItem } from '../../../../shared/model/media';
import type {
  Clip,
  Marker,
  SequenceTimeline,
  Track,
  TrackKind,
} from '../../../../shared/model/timeline';
import type { Frames } from '../../../../shared/brand';
import { convertFrames } from '../../../../shared/time';
import type { Rational } from '../../../../shared/time';
import { sourceSeconds } from '../program/schedule';
import { applyTimelineCommand } from '../../../../shared/timeline/edit';
import { mediaFacts } from '../../../../shared/timeline/media-facts';
import { fillTransform, shapesDiffer } from '../../../../shared/timeline/transform';
import type { MediaFacts, MediaLookup } from '../../../../shared/timeline/media-facts';

/** In/out marks set in the source viewer, in viewer frames (out is inclusive). */
export interface SourceMarks {
  readonly in: number | null;
  readonly out: number | null;
}

export interface SourceRange {
  readonly sourceIn: Frames;
  /** Exclusive. */
  readonly sourceOut: Frames;
}

/**
 * The part of an item to place: its marked range, or all of it. Marks are in the source viewer's
 * frames (the video rate, or the project rate for sound-only media); the result is in source
 * units (frames, or samples for sound-only media).
 */
/** How long a still image is held when it's first placed on a timeline. */
export const STILL_DEFAULT_SECONDS = 5;

export function sourceRange(
  item: MediaItem,
  facts: MediaFacts,
  marks: SourceMarks | undefined,
  projectRate: Rational,
): SourceRange {
  const viewerRate = item.info.video?.frameRate ?? projectRate;
  const units = (frame: number): number =>
    convertFrames(toFrames(frame), viewerRate, facts.rate, 'floor');
  if (facts.still === true) {
    // A still has no in/out to mark: it's held for a default 5 seconds, then trimmed to taste.
    return {
      sourceIn: toFrames(0),
      sourceOut: toFrames(Math.round((STILL_DEFAULT_SECONDS * facts.rate.num) / facts.rate.den)),
    };
  }
  const sourceIn = marks?.in === null || marks?.in === undefined ? 0 : units(marks.in);
  const sourceOut =
    marks?.out === null || marks?.out === undefined
      ? facts.length
      : Math.min(facts.length, units(marks.out + 1));
  return sourceOut > sourceIn
    ? { sourceIn: toFrames(sourceIn), sourceOut: toFrames(sourceOut) }
    : { sourceIn: toFrames(0), sourceOut: facts.length };
}

/** Clip starts and ends, plus 0: where ↑/↓ jump to. */
export function editPoints(state: SequenceTimeline): number[] {
  const points = new Set<number>([0]);
  for (const clip of state.clips) {
    points.add(clip.start);
    points.add(clip.start + clip.duration);
  }
  return [...points].sort((a, b) => a - b);
}

/** Generous: an overwrite can split one clip per track, and links need ids too. */
export function freshIds(count: number): string[] {
  return Array.from({ length: count }, () => crypto.randomUUID());
}

export function libraryLookup(media: readonly MediaItem[]): MediaLookup {
  const facts = new Map<string, MediaFacts>();
  for (const item of media) {
    const fact = mediaFacts(item.id, item.info, item.role);
    if (fact !== undefined) {
      facts.set(item.id, fact);
    }
  }
  return (mediaId) => facts.get(mediaId);
}

/** The sequence after `command`, or null when the edit isn't possible. */
export function preview(
  state: SequenceTimeline,
  command: TimelineCommand,
  lookup: MediaLookup,
): SequenceTimeline | null {
  const result = applyTimelineCommand(state, command, lookup);
  return result.ok ? result.value : null;
}

/** The ids plus every clip linked to one of them (what an edit on them will touch). */
export function withLinked(clips: readonly Clip[], ids: Iterable<string>): Set<string> {
  const selected = new Set(ids);
  const links = new Set(
    clips.flatMap((clip) => (selected.has(clip.id) && clip.linkId !== null ? [clip.linkId] : [])),
  );
  for (const clip of clips) {
    if (clip.linkId !== null && links.has(clip.linkId)) {
      selected.add(clip.id);
    }
  }
  return selected;
}

function trackIndex(state: SequenceTimeline, trackId: string): Track | undefined {
  return state.tracks.find((track) => track.id === trackId);
}

/** How many tracks (of the dragged clip's kind) the pointer has moved, from `fromTrackId`. */
export function trackOffset(
  state: SequenceTimeline,
  fromTrackId: string,
  overTrackId: string | null,
): { video: number; audio: number } {
  const from = trackIndex(state, fromTrackId);
  const over = overTrackId === null ? undefined : trackIndex(state, overTrackId);
  if (from === undefined || over?.kind !== from.kind) {
    return { video: 0, audio: 0 };
  }
  const offset = over.index - from.index;
  return from.kind === 'video' ? { video: offset, audio: 0 } : { video: 0, audio: offset };
}

export function moveCommand(
  state: SequenceTimeline,
  clipIds: readonly string[],
  delta: number,
  offset: { video: number; audio: number },
  newIds: readonly string[],
): TimelineCommandOf<'timeline.move'> {
  return {
    type: 'timeline.move',
    sequenceId: state.sequence.id,
    clipIds,
    delta: toFrames(delta),
    trackOffset: offset,
    newIds,
  };
}

export function rollCommand(
  state: SequenceTimeline,
  clipId: string,
  edge: 'start' | 'end',
  delta: number,
): TimelineCommandOf<'timeline.roll'> {
  return {
    type: 'timeline.roll',
    sequenceId: state.sequence.id,
    clipId,
    edge,
    delta: toFrames(delta),
  };
}

export function slipCommand(
  state: SequenceTimeline,
  clipId: string,
  delta: number,
): TimelineCommandOf<'timeline.slip'> {
  return { type: 'timeline.slip', sequenceId: state.sequence.id, clipId, delta: toFrames(delta) };
}

export function trimCommand(
  state: SequenceTimeline,
  clipId: string,
  edge: 'start' | 'end',
  delta: number,
  ripple: boolean,
): TimelineCommandOf<'timeline.trim'> {
  return {
    type: 'timeline.trim',
    sequenceId: state.sequence.id,
    clipId,
    edge,
    delta: toFrames(delta),
    ripple,
  };
}

/** The track of `kind` numbered like `index` (V2 ↔ A2), else the first one (V1 / A1). */
function pairedTrack(state: SequenceTimeline, kind: TrackKind, index: number): Track | undefined {
  return (
    state.tracks.find((track) => track.kind === kind && track.index === index) ??
    state.tracks.find((track) => track.kind === kind && track.index === 0)
  );
}

/**
 * Dropping media: the hovered track gets its stream, and the other stream goes on the track with
 * the same number (dropping on V2 puts the sound on A2), falling back to V1 / A1. Whole items are
 * placed back to back.
 */
export function dropCommand(
  state: SequenceTimeline,
  items: readonly MediaItem[],
  at: number,
  overTrack: Track | undefined,
  mode: 'insert' | 'overwrite',
  lookup: MediaLookup,
  newIds: readonly string[],
  range: (item: MediaItem, facts: MediaFacts) => SourceRange = (_item, facts) => ({
    sourceIn: toFrames(0),
    sourceOut: facts.length,
  }),
): TimelineCommandOf<'timeline.addClips'> | null {
  const index = overTrack?.index ?? 0;
  const videoTrack = overTrack?.kind === 'video' ? overTrack : pairedTrack(state, 'video', index);
  const audioTrack = overTrack?.kind === 'audio' ? overTrack : pairedTrack(state, 'audio', index);
  const placed = items.flatMap((item) => {
    const facts = lookup(item.id);
    if (facts === undefined || facts.length < 1) {
      return [];
    }
    const { sourceIn, sourceOut } = range(item, facts);
    return [
      {
        mediaId: item.id,
        sourceIn,
        sourceOut,
        videoTrackId: facts.hasVideo ? (videoTrack?.id ?? null) : null,
        audioTrackId: facts.hasAudio ? (audioTrack?.id ?? null) : null,
      },
    ];
  });
  if (placed.length === 0) {
    return null;
  }
  return {
    type: 'timeline.addClips',
    sequenceId: state.sequence.id,
    mode,
    at: toFrames(at),
    items: placed,
    newIds,
  };
}

export function splitCommand(
  state: SequenceTimeline,
  clipIds: readonly string[],
  at: number,
  /** False: only these clips, not their linked partners. */
  linked = true,
): TimelineCommandOf<'timeline.split'> | null {
  const spanning = state.clips.filter(
    (clip) => clipIds.includes(clip.id) && clip.start < at && clip.start + clip.duration > at,
  );
  return spanning.length === 0
    ? null
    : {
        type: 'timeline.split',
        sequenceId: state.sequence.id,
        at: toFrames(at),
        clipIds: spanning.map((clip) => clip.id),
        newIds: freshIds(spanning.length * 4 + 4),
        ...(linked ? {} : { linked: false }),
      };
}

/** Clips under the playhead on unlocked tracks (what "split at playhead" cuts with nothing selected). */
export function clipsAt(state: SequenceTimeline, frame: number): Clip[] {
  const unlocked = new Set(state.tracks.filter((t) => !t.locked).map((t) => t.id));
  return state.clips.filter(
    (clip) =>
      unlocked.has(clip.trackId) && clip.start < frame && clip.start + clip.duration > frame,
  );
}

// --- filling recipe slots ---------------------------------------------------------

/** A slot is any range marker. The shortest one containing `frame` (slots don't usually nest). */
export function slotAt(state: SequenceTimeline, frame: number): Marker | undefined {
  return state.markers
    .filter((m) => m.duration > 0 && m.start <= frame && frame < m.start + m.duration)
    .sort((a, b) => a.duration - b.duration)[0];
}

/** Range markers in timeline order with nothing on `trackId` overlapping them. */
export function emptySlots(state: SequenceTimeline, trackId: string): Marker[] {
  return state.markers
    .filter((m) => m.duration > 0)
    .filter(
      (m) =>
        !state.clips.some(
          (clip) =>
            clip.trackId === trackId &&
            clip.start < m.start + m.duration &&
            clip.start + clip.duration > m.start,
        ),
    )
    .sort((a, b) => a.start - b.start);
}

/**
 * The part of an item that fills a slot: from its in-mark (or its start), moved earlier if
 * needed so a whole slot fits. If the item is shorter than the slot, it fills what it can.
 */
export function slotFill(
  slot: Marker,
  item: MediaItem,
  facts: MediaFacts,
  marks: SourceMarks | undefined,
  projectRate: Rational,
  sequenceRate: Rational,
  /** Where to start in the source (e.g. a matched shot), instead of the in-mark. */
  startAt?: number,
): { readonly sourceIn: Frames; readonly duration: Frames } | null {
  const needed = convertFrames(slot.duration, sequenceRate, facts.rate, 'ceil');
  const preferred = startAt ?? sourceRange(item, facts, marks, projectRate).sourceIn;
  const sourceIn = Math.max(0, Math.min(preferred, facts.length - needed));
  const available = facts.length - sourceIn;
  const duration =
    available >= needed
      ? slot.duration
      : convertFrames(toFrames(available), facts.rate, sequenceRate, 'floor');
  return duration >= 1 ? { sourceIn: toFrames(sourceIn), duration: toFrames(duration) } : null;
}

/** Fills `slots` in order with `items` (one each, as far as they go), on `trackId`. */
export function fillCommand(
  state: SequenceTimeline,
  slots: readonly Marker[],
  items: readonly MediaItem[],
  trackId: string,
  lookup: MediaLookup,
  marksFor: (mediaId: string) => SourceMarks | undefined,
  projectRate: Rational,
): TimelineCommandOf<'timeline.place'> | null {
  const usable = items.filter((item) => {
    const facts = lookup(item.id);
    return facts !== undefined && facts.hasVideo && !facts.reference;
  });
  return placeCommand(
    state,
    slots.slice(0, usable.length).map((slot, index) => {
      const item = usable[index];
      return item === undefined ? null : { slot, item, startAt: undefined };
    }),
    trackId,
    lookup,
    marksFor,
    projectRate,
  );
}

/** Fills each slot with its chosen item (from a start frame, or its in-mark); null skips it. */
export function placeCommand(
  state: SequenceTimeline,
  picks: readonly ({
    readonly slot: Marker;
    readonly item: MediaItem;
    readonly startAt: number | undefined;
  } | null)[],
  trackId: string,
  lookup: MediaLookup,
  marksFor: (mediaId: string) => SourceMarks | undefined,
  projectRate: Rational,
): TimelineCommandOf<'timeline.place'> | null {
  const placements = picks.flatMap((pick) => {
    if (pick === null) {
      return [];
    }
    const { slot, item } = pick;
    const facts = lookup(item.id);
    if (facts === undefined) {
      return [];
    }
    const fill = slotFill(
      slot,
      item,
      facts,
      marksFor(item.id),
      projectRate,
      state.sequence.frameRate,
      pick.startAt,
    );
    if (fill === null) {
      return [];
    }
    // A landscape clip in a vertical reel (or the reverse) fills the frame rather than sitting
    // in a thin strip between bars; it can be reframed afterwards.
    const picture = item.info.video === null ? null : displaySize(item.info.video);
    const frame = { width: state.sequence.width, height: state.sequence.height };
    const transform =
      picture !== null && shapesDiffer(picture, frame) ? fillTransform(picture, frame) : undefined;
    return [
      {
        mediaId: item.id,
        trackId,
        at: slot.start,
        ...fill,
        ...(transform === undefined ? {} : { transform }),
      },
    ];
  });
  return placements.length === 0
    ? null
    : {
        type: 'timeline.place',
        sequenceId: state.sequence.id,
        placements,
        newIds: freshIds(placements.length * 2 + 4),
      };
}

/**
 * The two frames to show side by side while rolling or slipping: for a roll, the outgoing
 * clip's last frame and the incoming clip's first; for a slip, the clip's first and last.
 */
export function trimFramesFor(
  state: SequenceTimeline,
  command: TimelineCommand,
  lookup: MediaLookup,
): {
  readonly left: { mediaId: string; seconds: number; label: string };
  readonly right: { mediaId: string; seconds: number; label: string };
} | null {
  const at = (clip: Clip, frame: number, label: string) => {
    const facts = lookup(clip.mediaId);
    return facts === undefined
      ? null
      : {
          mediaId: clip.mediaId,
          seconds: sourceSeconds(clip, frame, state.sequence.frameRate, facts, 'centre'),
          label,
        };
  };
  const clip = state.clips.find(
    (candidate) =>
      (command.type === 'timeline.roll' || command.type === 'timeline.slip') &&
      candidate.id === command.clipId,
  );
  if (clip === undefined) {
    return null;
  }
  let left: ReturnType<typeof at> = null;
  let right: ReturnType<typeof at> = null;
  if (command.type === 'timeline.roll') {
    const cut = command.edge === 'start' ? clip.start : clip.start + clip.duration;
    const outgoing = state.clips.find(
      (other) => other.trackId === clip.trackId && other.start + other.duration === cut,
    );
    const incoming = state.clips.find(
      (other) => other.trackId === clip.trackId && other.start === cut,
    );
    left = outgoing === undefined ? null : at(outgoing, cut - 1, 'Out');
    right = incoming === undefined ? null : at(incoming, cut, 'In');
  } else if (command.type === 'timeline.slip') {
    left = at(clip, clip.start, 'First frame');
    right = at(clip, clip.start + clip.duration - 1, 'Last frame');
  }
  return left === null || right === null ? null : { left, right };
}
