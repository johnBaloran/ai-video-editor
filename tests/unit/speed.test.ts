import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { Speed } from '../../src/shared/model/timeline';
import {
  framesToPlay,
  playedFrames,
  sourceUnits,
  speedAt,
  speedFrom,
  speedUntil,
} from '../../src/shared/timeline/speed';

const keys = (ease: Speed['ease'], ...points: [number, number][]): Speed => ({
  ease,
  keys: points.map(([frame, speed]) => ({ frame: toFrames(frame), speed })),
});
const FPS30 = { num: 30, den: 1 };

describe('speed curves', () => {
  it('constant: n frames play n × speed frames of source', () => {
    const double = keys('linear', [0, 2]);
    expect(playedFrames(double, 30)).toBe(60);
    expect(playedFrames(undefined, 30)).toBe(30);
    expect(playedFrames(double, -10)).toBe(-20); // before the start, at the first speed
    expect(speedAt(double, 1000)).toBe(2);
  });

  it('linear and smooth ramps integrate exactly (average speed over a symmetric ramp)', () => {
    const linear = keys('linear', [0, 1], [30, 3]);
    expect(playedFrames(linear, 30)).toBeCloseTo(60, 10); // average 2×
    expect(playedFrames(linear, 60)).toBeCloseTo(150, 10); // then 3× for 30 more
    const eased = keys('smooth', [0, 1], [30, 3]);
    expect(playedFrames(eased, 30)).toBeCloseTo(60, 10); // smoothstep is symmetric too
    expect(speedAt(eased, 15)).toBeCloseTo(2, 10);
    expect(speedAt(eased, 3)).toBeLessThan(speedAt(linear, 3)); // eases in
  });

  it('matches the exact rational conversion when there is no speed', () => {
    const ntsc = { num: 30000, den: 1001 };
    for (const frames of [0, 1, 29, 30, 1799]) {
      expect(sourceUnits({}, frames, FPS30, ntsc, 'floor')).toBe(
        Math.floor((frames * 30000) / 30030),
      );
    }
    expect(sourceUnits({ speed: keys('linear', [0, 2]) }, 30, FPS30, FPS30, 'ceil')).toBe(60);
  });

  it('rebases a curve when the head moves, and drops keys past a new tail', () => {
    const ramp = keys('linear', [0, 1], [30, 3]);
    expect(speedFrom(ramp, 15)).toEqual(keys('linear', [0, 2], [15, 3]));
    expect(speedFrom(ramp, -10)).toEqual(keys('linear', [0, 1], [10, 1], [40, 3]));
    // Cut at 20: the ramp keeps its shape up to there (2.33× at the new end).
    expect(speedUntil(ramp, 20)).toEqual(keys('linear', [0, 1], [20, 1 + (2 * 20) / 30]));
    expect(speedUntil(ramp, 30)).toEqual(ramp); // a key exactly at the end is kept
    expect(speedUntil(keys('linear', [0, 2], [40, 2]), 20)).toEqual(keys('linear', [0, 2]));
  });

  it('finds the length that plays a given amount of source', () => {
    expect(framesToPlay(keys('linear', [0, 2]), 100)).toBe(50);
    expect(framesToPlay(keys('linear', [0, 0.5]), 100)).toBe(200);
    expect(framesToPlay(undefined, 37)).toBe(37);
  });
});
