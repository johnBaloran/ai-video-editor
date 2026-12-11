import { describe, expect, it } from 'vitest';

import type { FrameStats } from '../../src/shared/analysis/frame-stats';
import { analyseFootage, FootageAnalysisSchema, shotTags } from '../../src/shared/analysis/shots';

const RATE = { num: 30, den: 1 };
const steady: FrameStats = { brightness: 120, sharpness: 30, dx: 0, dy: 0, change: 2 };
const frames = (n: number, make: (i: number) => Partial<FrameStats> = () => ({})): FrameStats[] =>
  Array.from({ length: n }, (_, i) => ({ ...steady, ...make(i) }));

describe('footage analysis', () => {
  it('splits shots at cuts and describes each: still, then panning right', () => {
    const stats = [
      ...frames(60),
      ...frames(90, (i) => ({ dx: 2 / 160, change: i === 0 ? 70 : 3 })),
    ];
    const analysis = analyseFootage(stats, RATE);
    expect(FootageAnalysisSchema.safeParse(analysis).success).toBe(true);
    expect(analysis.shots.map((shot) => [shot.from, shot.to])).toEqual([
      [0, 60],
      [60, 150],
    ]);
    const [still, pan] = analysis.shots;
    expect(still?.direction).toBe('still');
    expect(still?.motionPeak).toBeNull();
    expect(pan?.direction).toBe('right');
    // 2 px a frame at 160 wide, 30 fps: 0.375 frame widths a second.
    expect(pan?.speed).toBeCloseTo(0.375, 2);
    expect(pan?.shake).toBeLessThan(0.05);
    expect(analysis.wipes).toEqual([]);
  });

  it('scores shake from jitter, not from smooth movement', () => {
    const shaky = analyseFootage(
      frames(90, (i) => ({ dx: (i % 2 === 0 ? 2 : -2) / 160 })),
      RATE,
    );
    expect(shaky.shots[0]?.shake).toBeGreaterThan(0.8);
    expect(shaky.shots[0]?.direction).toBe('still');
    const panUp = analyseFootage(
      frames(90, () => ({ dy: -1.5 / 90 })),
      RATE,
    );
    expect(panUp.shots[0]?.direction).toBe('up');
    expect(panUp.shots[0]?.shake).toBeLessThan(0.05);
  });

  it('finds where movement peaks (a cut-on-action point)', () => {
    // Speeds up to frame 45, then slows down.
    const whip = analyseFootage(
      frames(90, (i) => ({ dx: (6 * (1 - Math.abs(i - 45) / 45)) / 160 })),
      RATE,
    );
    expect(whip.shots[0]?.motionPeak).toBeGreaterThanOrEqual(43);
    expect(whip.shots[0]?.motionPeak).toBeLessThanOrEqual(47);
  });

  it('finds a hand over the lens as a wipe, without splitting it into cuts', () => {
    const stats = frames(120, (i) =>
      i >= 50 && i < 58
        ? { brightness: i === 54 ? 6 : 15, sharpness: 1, change: i === 50 || i === 58 ? 60 : 8 }
        : {},
    );
    stats[58] = { ...steady, change: 60 };
    const analysis = analyseFootage(stats, RATE);
    expect(analysis.wipes).toEqual([{ frame: 54, from: 50, to: 58 }]);
    expect(analysis.shots).toHaveLength(1);
  });

  it('picks the sharpest frame in the middle half as the key frame, and rates sharpness', () => {
    const stats = frames(100, (i) => ({ sharpness: i === 10 ? 60 : i === 60 ? 50 : 20 }));
    const shot = analyseFootage(stats, RATE).shots[0];
    expect(shot?.keyFrame).toBe(60); // frame 10 is sharper but outside the middle half
    expect(shot?.sharpness).toBeCloseTo(0.5, 2);
    expect(analyseFootage([], RATE)).toMatchObject({ frames: 0, shots: [], wipes: [] });
  });

  it('describes shots in the camera’s terms', () => {
    const shot = {
      from: 0,
      to: 30,
      keyFrame: 15,
      brightness: 40,
      sharpness: 0.2,
      shake: 0.6,
      direction: 'left' as const,
      speed: 0.3,
      motionPeak: 10,
    };
    // The picture moving left means the camera panned right.
    expect(shotTags(shot)).toEqual(['Pans right', 'Shaky', 'Dark', 'Soft']);
    expect(
      shotTags({ ...shot, direction: 'still', shake: 0.1, brightness: 120, sharpness: 0.8 }),
    ).toEqual(['Still', 'Steady']);
  });
});
