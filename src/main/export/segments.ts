/**
 * Chunked export: the picture is rendered in chunks of a few seconds, each cached under a
 * fingerprint of everything that affects it, so a re-export only renders the chunks whose clips,
 * text, media or settings changed. Chunks are cut only where nothing spans the cut (no
 * transition or effect in progress), so each renders exactly as the whole timeline would there.
 */
import { createHash } from 'node:crypto';

import type { Clip, SequenceTimeline, TextItem } from '../../shared/model/timeline';
import type { MediaLookup } from '../../shared/timeline/media-facts';
import { effectsFrom, effectsUntil } from '../../shared/timeline/effects';
import { sequenceDuration } from '../../shared/timeline/invariants';
import { sourceUnits, speedFrom, speedUntil } from '../../shared/timeline/speed';
import { transitionWindow, withoutTransition } from '../../shared/timeline/transitions';
import { toFrames } from '../../shared/brand';

/** Target chunk length in frames (about four seconds at 30 fps). */
export const CHUNK_FRAMES = 120;

/** Frames strictly inside something that must not be cut: transitions and clip effects. */
function blocked(sequence: SequenceTimeline): (frame: number) => boolean {
  const spans: [number, number][] = [];
  const videoTracks = new Set(
    sequence.tracks.filter((track) => track.kind === 'video').map((track) => track.id),
  );
  for (const clip of sequence.clips) {
    if (!videoTracks.has(clip.trackId)) {
      continue;
    }
    const window = transitionWindow(clip);
    if (window !== null) {
      spans.push([window.start, window.end]);
    }
    for (const effect of clip.effects ?? []) {
      spans.push([clip.start + effect.at, clip.start + effect.at + effect.duration]);
    }
  }
  return (frame) => spans.some(([from, to]) => frame > from && frame < to);
}

/** Where to cut the picture into chunks: [0, …, end]. */
export function chunkBoundaries(sequence: SequenceTimeline, every = CHUNK_FRAMES): number[] {
  const end = sequenceDuration(sequence);
  const isBlocked = blocked(sequence);
  const cuts = [0];
  let target = every;
  while (target < end) {
    let frame = target;
    while (frame < end && isBlocked(frame)) {
      frame++;
    }
    const previous = cuts[cuts.length - 1] ?? 0;
    if (frame < end && frame - previous >= every / 2) {
      cuts.push(frame);
    }
    target = Math.max(target + every, frame + every / 2);
  }
  cuts.push(end);
  return cuts;
}

/**
 * The part of the timeline's picture between frames [from, to), moved to start at 0 — clips
 * and text cut with the same rules as edits — plus how far into each text item it starts.
 */
export function windowSequence(
  sequence: SequenceTimeline,
  from: number,
  to: number,
  media: MediaLookup,
): { readonly sequence: SequenceTimeline; readonly textOffsets: Map<string, number> } {
  const rate = sequence.sequence.frameRate;
  const videoTracks = new Set(
    sequence.tracks.filter((track) => track.kind === 'video').map((track) => track.id),
  );
  const clips: Clip[] = [];
  for (const clip of sequence.clips) {
    const end = clip.start + clip.duration;
    if (!videoTracks.has(clip.trackId) || end <= from || clip.start >= to) {
      continue;
    }
    const head = Math.max(0, from - clip.start);
    const duration = Math.min(end, to) - Math.max(clip.start, from);
    const facts = media(clip.mediaId);
    const sourceIn =
      head === 0 || facts === undefined
        ? clip.sourceIn
        : clip.sourceIn + sourceUnits(clip, head, rate, facts.rate, 'floor');
    const speed = speedUntil(speedFrom(clip.speed, head), duration);
    const effects = effectsUntil(effectsFrom(clip.effects, head), duration);
    // A transition stays only when its clip starts inside the chunk (cuts never split one).
    const rest = withoutTransition({ ...clip, speed: undefined, effects: undefined });
    const transition = clip.transition;
    clips.push({
      ...rest,
      start: toFrames(Math.max(clip.start, from) - from),
      duration: toFrames(duration),
      sourceIn: toFrames(sourceIn),
      ...(speed === undefined ? {} : { speed }),
      ...(effects === undefined ? {} : { effects }),
      ...(transition !== undefined && head === 0 ? { transition } : {}),
    });
  }
  const textOffsets = new Map<string, number>();
  const texts: TextItem[] = [];
  for (const text of sequence.texts) {
    const end = text.start + text.duration;
    if (end <= from || text.start >= to) {
      continue;
    }
    const head = Math.max(0, from - text.start);
    textOffsets.set(text.id, head);
    texts.push({
      ...text,
      start: toFrames(Math.max(text.start, from) - from),
      duration: toFrames(Math.min(end, to) - Math.max(text.start, from)),
    });
  }
  return {
    sequence: { ...sequence, clips, texts, markers: [] },
    textOffsets,
  };
}

/** A chunk's cache key: everything that changes its pictures, hashed. */
export function chunkKey(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}
