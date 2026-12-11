import { describe, expect, it } from 'vitest';

import { cutFlow, cutPoints, shotAt } from '../../src/shared/analysis/cut-points';
import type { FootageAnalysis, Shot } from '../../src/shared/analysis/shots';

const shot = (from: number, to: number, extra: Partial<Shot> = {}): Shot => ({
  from,
  to,
  keyFrame: from,
  brightness: 120,
  sharpness: 0.8,
  shake: 0,
  direction: 'still',
  speed: 0,
  motionPeak: null,
  ...extra,
});

const analysis: FootageAnalysis = {
  version: 1,
  rate: { num: 30, den: 1 },
  frames: 120,
  shots: [shot(0, 60), shot(60, 120, { direction: 'left', speed: 0.3, motionPeak: 90 })],
  wipes: [{ frame: 30, from: 28, to: 33 }],
};

describe('cut points', () => {
  it('merges covered lens, fastest moves and pose moments in time order', () => {
    expect(
      cutPoints(analysis, [
        { frame: 45, kind: 'jumpTop', strength: 0.3 },
        { frame: 90, kind: 'handsHighest', strength: 0.7 },
      ]),
    ).toEqual([
      { frame: 30, kind: 'lensCovered' },
      { frame: 45, kind: 'jumpTop' },
      { frame: 90, kind: 'fastestMove' },
      { frame: 90, kind: 'handsHighest' },
    ]);
    expect(cutPoints(null, [{ frame: 5, kind: 'jumpTop', strength: 0.3 }])).toEqual([
      { frame: 5, kind: 'jumpTop' },
    ]);
  });

  it('finds the shot a frame is in', () => {
    expect(shotAt(analysis, 10)?.from).toBe(0);
    expect(shotAt(analysis, 60)?.from).toBe(60);
    expect(shotAt(analysis, 500)?.from).toBe(60);
  });

  it('rates cuts by how the pictures move', () => {
    expect(cutFlow('left', 'left')).toBe('match');
    expect(cutFlow('left', 'right')).toBe('clash');
    expect(cutFlow('up', 'down')).toBe('clash');
    expect(cutFlow('left', 'up')).toBe('neutral');
    expect(cutFlow('still', 'right')).toBe('neutral');
  });
});
