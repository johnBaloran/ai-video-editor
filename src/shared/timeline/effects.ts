/**
 * Reel effects as pure functions of time: how a clip's picture is zoomed, shifted, blurred or
 * washed white at a frame. The preview draws these values now; export will turn the same
 * functions into FFmpeg expressions.
 */
import { toFrames } from '../brand';
import type { Effect } from '../model/timeline';

export interface EffectState {
  /** Extra zoom about the frame centre (1 = none). */
  readonly scale: number;
  /** Offset as fractions of the frame's width and height. */
  readonly x: number;
  readonly y: number;
  /** Blur radius as a fraction of the frame's width. */
  readonly blur: number;
  /** White wash over the picture, 0–1. */
  readonly flash: number;
}

export const NO_EFFECT: EffectState = { scale: 1, x: 0, y: 0, blur: 0, flash: 0 };

const easeOut = (t: number): number => 1 - (1 - t) * (1 - t) * (1 - t);

/** Deterministic pseudo-random in [-1, 1] for frame `n` and channel `c` (same every playback). */
function wobble(n: number, c: number): number {
  const v = Math.sin(n * 12.9898 + c * 78.233) * 43758.5453;
  return (v - Math.floor(v)) * 2 - 1;
}

/** The combined look of a clip's effects `frame` frames into the clip. */
export function effectState(effects: readonly Effect[] | undefined, frame: number): EffectState {
  if (effects === undefined) {
    return NO_EFFECT;
  }
  let { scale, x, y, blur, flash } = NO_EFFECT;
  for (const effect of effects) {
    const into = frame - effect.at;
    if (into < 0 || into >= effect.duration) {
      continue;
    }
    // 0 at the effect's start → 1 at its end.
    const t = (into + 0.5) / effect.duration;
    switch (effect.kind) {
      case 'zoomPunch':
        // Snap in, then ease back out.
        scale *= 1 + 0.25 * effect.amount * (1 - easeOut(t));
        break;
      case 'shake': {
        const decay = 1 - t;
        x += 0.03 * effect.amount * decay * wobble(into, 1);
        y += 0.03 * effect.amount * decay * wobble(into, 2);
        scale *= 1 + 0.06 * effect.amount; // a touch of zoom so the edges never show
        break;
      }
      case 'flash':
        flash = Math.max(flash, effect.amount * (1 - easeOut(t)));
        break;
      case 'blurIn':
        blur += 0.02 * effect.amount * (1 - easeOut(t));
        break;
    }
  }
  return { scale, x, y, blur, flash };
}

/** Effects seen from `offset` frames into the clip (its head moved): shifted, or gone. */
export function effectsFrom(
  effects: readonly Effect[] | undefined,
  offset: number,
): readonly Effect[] | undefined {
  if (effects === undefined || offset === 0) {
    return effects;
  }
  const kept = effects
    .filter((effect) => effect.at + effect.duration > offset && effect.at >= offset)
    .map((effect) => ({ ...effect, at: toFrames(effect.at - offset) }));
  return kept.length === 0 ? undefined : kept;
}

/** Effects that still start inside a clip cut down to `duration` frames. */
export function effectsUntil(
  effects: readonly Effect[] | undefined,
  duration: number,
): readonly Effect[] | undefined {
  if (effects === undefined) {
    return undefined;
  }
  const kept = effects.filter((effect) => effect.at < duration);
  return kept.length === 0 ? undefined : kept.length === effects.length ? effects : kept;
}
