/**
 * Builds timeline commands from UI gestures and previews them with the same pure edit code the
 * main process runs, so a drag shows exactly what dropping will do. No DOM here.
 */
import { toFrames } from '../../../../shared/brand';
import type {
  TimelineCommand,
  TimelineCommandOf,
} from '../../../../shared/commands/timeline-commands';
import type { MediaItem } from '../../../../shared/model/media';
import type { Clip, SequenceTimeline, Track, TrackKind } from '../../../../shared/model/timeline';
import { applyTimelineCommand } from '../../../../shared/timeline/edit';
import { mediaFacts } from '../../../../shared/timeline/media-facts';
import type { MediaFacts, MediaLookup } from '../../../../shared/timeline/media-facts';

/** Generous: an overwrite can split one clip per track, and links need ids too. */
export function freshIds(count: number): string[] {
  return Array.from({ length: count }, () => crypto.randomUUID());
}

export function libraryLookup(media: readonly MediaItem[]): MediaLookup {
  const facts = new Map<string, MediaFacts>();
  for (const item of media) {
    const fact = mediaFacts(item.id, item.info);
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
): TimelineCommandOf<'timeline.addClips'> | null {
  const index = overTrack?.index ?? 0;
  const videoTrack = overTrack?.kind === 'video' ? overTrack : pairedTrack(state, 'video', index);
  const audioTrack = overTrack?.kind === 'audio' ? overTrack : pairedTrack(state, 'audio', index);
  const placed = items.flatMap((item) => {
    const facts = lookup(item.id);
    if (facts === undefined || facts.length < 1) {
      return [];
    }
    return [
      {
        mediaId: item.id,
        sourceIn: toFrames(0),
        sourceOut: facts.length,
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
