/**
 * Speed: how much source a clip plays. Positions stay integer frames; the speed curve's integral
 * (exact, piecewise polynomial) says how many "normal-speed sequence frames" of source have
 * played after n frames of the clip, which is then converted to whole source units. A clip
 * without a speed uses the exact rational conversion, unchanged.
 */
import { toFrames } from '../brand';
import type { Frames } from '../brand';
import type { Clip, Speed } from '../model/timeline';
import { convertFrames } from '../time';
import type { Rational } from '../time';

const smooth = (u: number): number => u * u * (3 - 2 * u);
/** ∫₀ᵘ smooth(x) dx */
const smoothIntegral = (u: number): number => u * u * u - (u * u * u * u) / 2;

/** Speed at `frame` frames into the clip (constant before the first key and after the last). */
export function speedAt(speed: Speed | undefined, frame: number): number {
  if (speed === undefined) {
    return 1;
  }
  const { keys } = speed;
  const first = keys[0];
  if (first === undefined || frame <= first.frame) {
    return first?.speed ?? 1;
  }
  for (let index = 1; index < keys.length; index++) {
    const a = keys[index - 1];
    const b = keys[index];
    if (a !== undefined && b !== undefined && frame < b.frame) {
      const u = (frame - a.frame) / (b.frame - a.frame);
      return a.speed + (b.speed - a.speed) * (speed.ease === 'smooth' ? smooth(u) : u);
    }
  }
  return keys[keys.length - 1]?.speed ?? 1;
}

/**
 * Source played after `frames` sequence frames of the clip, in normal-speed sequence frames
 * (negative `frames` extends back before the clip start at the first key's speed).
 */
export function playedFrames(speed: Speed | undefined, frames: number): number {
  if (speed === undefined) {
    return frames;
  }
  const { keys } = speed;
  const first = keys[0]?.speed ?? 1;
  if (frames <= 0) {
    return frames * first;
  }
  let total = 0;
  for (let index = 0; index < keys.length; index++) {
    const a = keys[index];
    const b = keys[index + 1];
    if (a === undefined) {
      break;
    }
    const segmentEnd = b === undefined ? Infinity : b.frame;
    const end = Math.min(frames, segmentEnd);
    if (end <= a.frame) {
      break;
    }
    if (b === undefined) {
      total += (end - a.frame) * a.speed;
      break;
    }
    const length = b.frame - a.frame;
    const u = (end - a.frame) / length;
    const delta = b.speed - a.speed;
    total +=
      speed.ease === 'smooth'
        ? length * (a.speed * u + delta * smoothIntegral(u))
        : length * (a.speed * u + (delta * u * u) / 2);
    if (frames <= segmentEnd) {
      break;
    }
  }
  return total;
}

/** Source units the first `frames` sequence frames of a clip cover. */
export function sourceUnits(
  clip: Pick<Clip, 'speed'>,
  frames: number,
  sequenceRate: Rational,
  mediaRate: Rational,
  rounding: 'floor' | 'ceil',
): number {
  if (clip.speed === undefined) {
    if (frames >= 0) {
      return convertFrames(toFrames(frames), sequenceRate, mediaRate, rounding);
    }
    // Before the clip start: the mirror image, rounded the other way.
    const back = convertFrames(
      toFrames(0 - frames),
      sequenceRate,
      mediaRate,
      rounding === 'floor' ? 'ceil' : 'floor',
    );
    return 0 - back;
  }
  const units =
    (playedFrames(clip.speed, frames) * sequenceRate.den * mediaRate.num) /
    (sequenceRate.num * mediaRate.den);
  // Tolerate float noise so exact multiples don't round the wrong way.
  const nudged = rounding === 'floor' ? units + 1e-9 : units - 1e-9;
  return rounding === 'floor' ? Math.floor(nudged) : Math.ceil(nudged);
}

/** The speed curve as seen from `offset` frames into the clip (for a clip whose head moved). */
export function speedFrom(speed: Speed | undefined, offset: number): Speed | undefined {
  if (speed === undefined || offset === 0) {
    return speed;
  }
  const later = speed.keys
    .filter((key) => key.frame > offset)
    .map((key) => ({ frame: toFrames(key.frame - offset), speed: key.speed }));
  return {
    ease: speed.ease,
    keys: [{ frame: toFrames(0), speed: speedAt(speed, Math.max(0, offset)) }, ...later],
  };
}

/**
 * The curve for a clip cut down to `duration` frames: keys past the new end go, and one is added
 * at the end with the speed the curve had there, so the remaining part keeps its shape.
 */
export function speedUntil(speed: Speed | undefined, duration: number): Speed | undefined {
  if (speed === undefined || speed.keys.every((key) => key.frame < duration)) {
    return speed;
  }
  const kept = speed.keys.filter((key) => key.frame < duration);
  const end = { frame: toFrames(duration), speed: speedAt(speed, duration) };
  const keys = kept.every((key) => key.speed === end.speed) ? kept : [...kept, end];
  return { ease: speed.ease, keys };
}

/** True when the speed is exactly normal (stored as no speed at all). */
export function isNormalSpeed(speed: Speed): boolean {
  return speed.keys.every((key) => key.speed === 1);
}

/**
 * Frames needed to play `sourceFrames` normal-speed frames of source at `speed` (rounded to the
 * nearest whole frame, at least 1) — how long a clip becomes when its speed changes.
 */
export function framesToPlay(speed: Speed | undefined, sourceFrames: number): Frames {
  let low = 1;
  let high = Math.max(2, Math.ceil(sourceFrames / 0.1) + 2);
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (playedFrames(speed, middle) < sourceFrames) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  // `low` covers the source; one less may be closer.
  const under = low - 1;
  return toFrames(
    under >= 1 &&
      Math.abs(playedFrames(speed, under) - sourceFrames) <
        Math.abs(playedFrames(speed, low) - sourceFrames)
      ? under
      : low,
  );
}
