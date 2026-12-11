/**
 * A transcript rough cut: which parts of a timeline clip to remove — long pauses and filler
 * words — as ranges of sequence frames, for one `timeline.cutRanges` edit.
 */
import type { Clip } from './model/timeline';
import type { Rational } from './time';
import { isFiller } from './transcript';
import type { Transcript } from './transcript';

export interface RoughCutOptions {
  readonly pauses: boolean;
  readonly fillers: boolean;
}

export interface RoughCut {
  readonly ranges: readonly { readonly start: number; readonly end: number }[];
  readonly pauses: number;
  readonly fillers: number;
  /** Sequence frames removed. */
  readonly frames: number;
}

/** A silence at least this long (ms) counts as a pause to cut. */
export const PAUSE_MS = 700;
/** Breath kept either side of a cut pause (ms). */
const BREATH_MS = 150;
/** Cuts shorter than this many frames aren't worth making. */
const MIN_FRAMES = 3;

/**
 * The parts of `clip` to remove, from its media's transcript. Null when the clip isn't at normal
 * speed (its timing wouldn't map simply onto the words).
 */
export function roughCut(
  transcript: Transcript,
  clip: Clip,
  sequenceRate: Rational,
  mediaRate: Rational,
  options: RoughCutOptions,
): RoughCut | null {
  if (clip.speed !== undefined) {
    return null;
  }
  // The clip shows source milliseconds [inMs, outMs).
  const inMs = (clip.sourceIn * mediaRate.den * 1000) / mediaRate.num;
  const outMs = inMs + (clip.duration * sequenceRate.den * 1000) / sequenceRate.num;
  const toFrame = (ms: number): number =>
    clip.start + Math.round(((ms - inMs) * sequenceRate.num) / (sequenceRate.den * 1000));
  const words = transcript.words.filter((word) => word.to > inMs && word.from < outMs);
  const cuts: { from: number; to: number; kind: 'pause' | 'filler' }[] = [];
  if (options.pauses) {
    const edges = [inMs, ...words.flatMap((word) => [word.from, word.to]), outMs];
    for (let i = 0; i + 1 < edges.length; i += 2) {
      const gapFrom = edges[i] ?? 0;
      const gapTo = edges[i + 1] ?? 0;
      if (gapTo - gapFrom >= PAUSE_MS) {
        const keepBefore = i === 0 ? 0 : BREATH_MS; // nothing to breathe after at the clip's start
        const keepAfter = i + 2 >= edges.length ? 0 : BREATH_MS;
        cuts.push({ from: gapFrom + keepBefore, to: gapTo - keepAfter, kind: 'pause' });
      }
    }
  }
  if (options.fillers) {
    words.forEach((word, i) => {
      if (isFiller(word.text)) {
        const before = words[i - 1]?.to ?? inMs;
        const after = words[i + 1]?.from ?? outMs;
        cuts.push({
          from: Math.max(before, word.from - 30),
          to: Math.min(after, word.to + 30),
          kind: 'filler',
        });
      }
    });
  }
  const clipEnd = clip.start + clip.duration;
  const ranges = cuts
    .map((cut) => ({
      start: Math.max(clip.start, toFrame(cut.from)),
      end: Math.min(clipEnd, toFrame(cut.to)),
      kind: cut.kind,
    }))
    .filter((range) => range.end - range.start >= MIN_FRAMES)
    .sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last !== undefined && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  const frames = merged.reduce((sum, range) => sum + range.end - range.start, 0);
  if (frames >= clip.duration) {
    return { ranges: [], pauses: 0, fillers: 0, frames: 0 };
  }
  return {
    ranges: merged,
    pauses: ranges.filter((range) => range.kind === 'pause').length,
    fillers: ranges.filter((range) => range.kind === 'filler').length,
    frames,
  };
}
