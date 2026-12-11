/**
 * Moments of action from the cached body landmarks (MediaPipe's 33 points, x/y 0–1 with y
 * downwards): the top of each jump and each time the hands are highest — natural cut points
 * ("cut on action"). Pure, so it runs anywhere the landmarks are.
 */
import type { Rational } from '../time';

/** MediaPipe pose landmark indices. */
const LEFT_WRIST = 15;
const RIGHT_WRIST = 16;
const LEFT_HIP = 23;
const RIGHT_HIP = 24;
const LEFT_ANKLE = 27;
const RIGHT_ANKLE = 28;

/** A point counts when MediaPipe is at least this sure it's visible. */
const VISIBLE = 0.5;
/** A peak must rise and fall by this share of the leg (hip to ankle), whatever the distance. */
const PROMINENCE = 0.08;

export type PoseMomentKind = 'jumpTop' | 'handsHighest';

export interface PoseMoment {
  /** Source frame. */
  readonly frame: number;
  readonly kind: PoseMomentKind;
  /** How big the movement was, in leg lengths (larger = clearer). */
  readonly strength: number;
}

type Landmarks = readonly (readonly number[] | null)[];

/** Mean height of visible points on a frame, or null. */
function heightOf(points: readonly number[] | null, indices: readonly number[]): number | null {
  if (points === null) {
    return null;
  }
  const ys = indices
    .filter((i) => (points[i * 3 + 2] ?? 0) >= VISIBLE)
    .map((i) => points[i * 3 + 1] ?? 0);
  return ys.length === 0 ? null : ys.reduce((a, b) => a + b, 0) / ys.length;
}

/** Fills gaps of up to `maxGap` frames linearly; longer gaps stay null. */
function fillGaps(values: readonly (number | null)[], maxGap: number): (number | null)[] {
  const out = [...values];
  let last = -1;
  values.forEach((value, i) => {
    if (value === null) {
      return;
    }
    const from = last >= 0 ? values[last] : null;
    if (from !== null && from !== undefined && i - last > 1 && i - last - 1 <= maxGap) {
      for (let j = last + 1; j < i; j++) {
        out[j] = from + ((value - from) * (j - last)) / (i - last);
      }
    }
    last = i;
  });
  return out;
}

function smooth(values: readonly (number | null)[], radius: number): (number | null)[] {
  return values.map((value, i) => {
    if (value === null) {
      return null;
    }
    let sum = 0;
    let n = 0;
    for (let j = i - radius; j <= i + radius; j++) {
      const v = values[j];
      if (v !== null && v !== undefined) {
        sum += v;
        n++;
      }
    }
    return sum / n;
  });
}

/**
 * Lowest points of `series` (highest on screen): lowest within `near` frames either side, rising
 * by at least `minDrop` on both sides within `window` frames, and at least `gap` frames apart.
 */
function highPoints(
  series: readonly (number | null)[],
  near: number,
  window: number,
  gap: number,
  minDrop: (frame: number) => number,
): { frame: number; drop: number }[] {
  const found: { frame: number; drop: number }[] = [];
  series.forEach((value, i) => {
    if (value === null) {
      return;
    }
    let left = value;
    let right = value;
    for (let j = i - 1; j >= Math.max(0, i - window); j--) {
      const v = series[j];
      if (v === null || v === undefined) {
        break;
      }
      if (v < value && i - j <= near) {
        return; // not the lowest nearby
      }
      left = Math.max(left, v);
    }
    for (let j = i + 1; j <= Math.min(series.length - 1, i + window); j++) {
      const v = series[j];
      if (v === null || v === undefined) {
        break;
      }
      if (v <= value && j - i <= near) {
        return; // not the lowest nearby (on a flat bottom, the last frame of it counts)
      }
      right = Math.max(right, v);
    }
    const drop = Math.min(left, right) - value;
    if (drop >= minDrop(i)) {
      const previous = found[found.length - 1];
      if (previous !== undefined && i - previous.frame < gap) {
        if (drop > previous.drop) {
          found[found.length - 1] = { frame: i, drop };
        }
        return;
      }
      found.push({ frame: i, drop });
    }
  });
  return found;
}

/** Jump tops and hands-highest moments in a clip's landmarks, in frame order. */
export function poseMoments(landmarks: Landmarks, rate: Rational): PoseMoment[] {
  const fps = rate.num / rate.den;
  const fill = (values: (number | null)[]): (number | null)[] =>
    smooth(fillGaps(values, Math.round(fps / 10)), Math.max(1, Math.round(fps / 30)));
  const hips = fill(landmarks.map((points) => heightOf(points, [LEFT_HIP, RIGHT_HIP])));
  const ankles = landmarks.map((points) => heightOf(points, [LEFT_ANKLE, RIGHT_ANKLE]));
  const wrists = fill(landmarks.map((points) => heightOf(points, [LEFT_WRIST, RIGHT_WRIST])));
  // Leg length per frame (hip to ankle), smoothed over the clip for a stable scale.
  const legs = hips.map((hip, i) => {
    const ankle = ankles[i];
    return hip === null || ankle === null || ankle === undefined ? null : ankle - hip;
  });
  const known = legs.filter((leg): leg is number => leg !== null && leg > 0);
  const leg = known.length === 0 ? 0.25 : (known.sort((a, b) => a - b)[known.length >> 1] ?? 0.25);
  const near = Math.round(fps * 0.25);
  const window = Math.round(fps * 0.5);
  const gap = Math.round(fps * 0.2);
  const moments: PoseMoment[] = [
    ...highPoints(hips, near, window, gap, () => PROMINENCE * leg).map(({ frame, drop }) => ({
      frame,
      kind: 'jumpTop' as const,
      strength: drop / leg,
    })),
    ...highPoints(wrists, near, window, gap, () => 2 * PROMINENCE * leg).map(({ frame, drop }) => ({
      frame,
      kind: 'handsHighest' as const,
      strength: drop / leg,
    })),
  ];
  return moments.sort((a, b) => a.frame - b.frame);
}
