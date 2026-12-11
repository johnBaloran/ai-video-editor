import { describe, expect, it } from 'vitest';

import { poseMoments } from '../../src/shared/masks/pose';

const RATE = { num: 30, den: 1 };

/** 33 landmarks with the hips at `hip`, ankles 0.25 below, wrists at `wrist`; all visible. */
function body(hip: number, wrist: number, visibility = 1): number[] {
  const points = new Array<number>(99).fill(0);
  const set = (index: number, y: number): void => {
    points[index * 3] = 0.5;
    points[index * 3 + 1] = y;
    points[index * 3 + 2] = visibility;
  };
  set(23, hip);
  set(24, hip);
  set(27, hip + 0.25);
  set(28, hip + 0.25);
  set(15, wrist);
  set(16, wrist);
  return points;
}

/** Jumps peaking every `period` frames, starting at `first` (hips rise 0.05 at the peak). */
function jumping(frames: number, first: number, period: number): (number[] | null)[] {
  return Array.from({ length: frames }, (_, f) => {
    const phase = (((f - first) % period) + period) % period;
    const distance = Math.min(phase, period - phase) / (period / 2); // 0 at a peak, 1 between
    return body(0.5 - 0.05 * (1 - distance), 0.6);
  });
}

const frames = (moments: readonly { frame: number; kind: string }[], kind: string): number[] =>
  moments.filter((moment) => moment.kind === kind).map((moment) => moment.frame);

describe('pose moments', () => {
  it('finds the top of each jump', () => {
    expect(frames(poseMoments(jumping(150, 15, 30), RATE), 'jumpTop')).toEqual([
      15, 45, 75, 105, 135,
    ]);
  });

  it('finds nothing when someone stands still or barely moves', () => {
    const still = Array.from({ length: 90 }, () => body(0.5, 0.6));
    expect(poseMoments(still, RATE)).toEqual([]);
    const sway = Array.from({ length: 90 }, (_, f) => body(0.5 + 0.005 * Math.sin(f / 3), 0.6));
    expect(poseMoments(sway, RATE)).toEqual([]);
  });

  it('finds hands at their highest, and ignores points MediaPipe can’t see', () => {
    const wave = Array.from({ length: 120 }, (_, f) =>
      body(0.5, 0.45 - 0.15 * Math.cos((2 * Math.PI * (f - 20)) / 60)),
    );
    expect(frames(poseMoments(wave, RATE), 'handsHighest')).toEqual([20, 80]);
    const hidden = wave.map((points) =>
      body(points[23 * 3 + 1] ?? 0, points[15 * 3 + 1] ?? 0, 0.2),
    );
    expect(poseMoments(hidden, RATE)).toEqual([]);
  });

  it('bridges a short dropout but not a long one', () => {
    const short = jumping(90, 45, 60).map((points, f) => (f >= 43 && f <= 44 ? null : points));
    expect(frames(poseMoments(short, RATE), 'jumpTop')).toEqual([45]);
    const long = jumping(90, 45, 60).map((points, f) => (f >= 30 && f <= 60 ? null : points));
    expect(frames(poseMoments(long, RATE), 'jumpTop')).toEqual([]);
  });
});
