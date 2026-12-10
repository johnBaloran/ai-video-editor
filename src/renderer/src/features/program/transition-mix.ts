/**
 * How a transition looks at a moment in it, as pure numbers the compositor draws: how strongly
 * each side shows, how far it's zoomed, any colour washed over the frame, which blocks of the
 * incoming picture are revealed, and the sound levels of a crossfade.
 */
import type { Clip, SequenceTimeline, TransitionKind } from '../../../../shared/model/timeline';
import { outgoingClip, transitionWindow } from '../../../../shared/timeline/transitions';

export interface SideDraw {
  /** 0–1, multiplied with the clip's own opacity. */
  readonly alpha: number;
  /** Zoom about the frame centre (1 = as placed). */
  readonly scale: number;
  /** 0–1: how much zoom-blur ghosting to add. */
  readonly blur: number;
}

export interface Mix {
  readonly from: SideDraw | null;
  readonly to: SideDraw | null;
  /** A colour washed over the frame (dips, flash). */
  readonly overlay: { readonly colour: string; readonly alpha: number } | null;
  /** Block indices (row-major, BLOCK_COLUMNS × BLOCK_ROWS) of `to` that are revealed; null = all. */
  readonly blocks: readonly number[] | null;
}

export const BLOCK_COLUMNS = 8;
export const BLOCK_ROWS = 5;
const BLOCK_COUNT = BLOCK_COLUMNS * BLOCK_ROWS;
/**
 * When each block appears (0–1): the golden-ratio sequence spreads them evenly and in a fixed,
 * scattered order — a closed form, so the export's FFmpeg expression computes the same.
 */
export function blockThreshold(block: number): number {
  const v = (block + 1) * GOLDEN;
  return v - Math.floor(v);
}
const GOLDEN = 0.6180339887498949;

const side = (alpha: number, scale = 1, blur = 0): SideDraw => ({ alpha, scale, blur });

/** The look of `kind` at `progress` (0 = all outgoing, 1 = all incoming). */
export function transitionMix(kind: TransitionKind, progress: number): Mix {
  const p = Math.min(1, Math.max(0, progress));
  const firstHalf = p < 0.5;
  switch (kind) {
    case 'dissolve':
    case 'crossfade':
      return { from: side(1), to: side(p), overlay: null, blocks: null };
    case 'dipBlack':
    case 'dipWhite':
      return {
        from: firstHalf ? side(1) : null,
        to: firstHalf ? null : side(1),
        overlay: {
          colour: kind === 'dipBlack' ? '#000' : '#fff',
          alpha: firstHalf ? p * 2 : (1 - p) * 2,
        },
        blocks: null,
      };
    case 'flash':
      // A hard cut in the middle under a quick white flash.
      return {
        from: firstHalf ? side(1) : null,
        to: firstHalf ? null : side(1),
        overlay: { colour: '#fff', alpha: Math.max(0, 1 - Math.abs(p - 0.5) * 4) },
        blocks: null,
      };
    case 'zoom': {
      // Punch into the outgoing picture, cut, and settle out of the incoming one.
      const t = firstHalf ? p * 2 : (1 - p) * 2;
      const draw = side(1, 1 + 0.6 * t * t, t);
      return {
        from: firstHalf ? draw : null,
        to: firstHalf ? null : draw,
        overlay: null,
        blocks: null,
      };
    }
    case 'blocks':
      return {
        from: side(1),
        to: side(1),
        overlay: null,
        blocks: Array.from({ length: BLOCK_COUNT }, (_, block) => block).filter(
          (block) => blockThreshold(block) < p,
        ),
      };
  }
}

/** Equal-power crossfade levels, so the sound doesn't dip in the middle. */
export function crossfadeGains(progress: number): { readonly from: number; readonly to: number } {
  const p = Math.min(1, Math.max(0, progress));
  return { from: Math.cos((p * Math.PI) / 2), to: Math.sin((p * Math.PI) / 2) };
}

export interface ActiveTransition {
  readonly outgoing: Clip;
  readonly incoming: Clip;
  readonly kind: TransitionKind;
  /** 0–1 through the transition, at the middle of the frame. */
  readonly progress: number;
}

/** The transition playing on `trackId` at sequence frame `frame`, if any. */
export function transitionAt(
  sequence: SequenceTimeline,
  trackId: string,
  frame: number,
): ActiveTransition | null {
  for (const incoming of sequence.clips) {
    if (incoming.trackId !== trackId || incoming.transition === undefined) {
      continue;
    }
    const window = transitionWindow(incoming);
    if (window === null || frame < window.start || frame >= window.end) {
      continue;
    }
    const outgoing = outgoingClip(sequence, incoming);
    if (outgoing === undefined) {
      return null;
    }
    return {
      outgoing,
      incoming,
      kind: incoming.transition.kind,
      progress: (frame - window.start + 0.5) / incoming.transition.duration,
    };
  }
  return null;
}
