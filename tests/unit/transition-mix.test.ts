import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { Clip, SequenceTimeline } from '../../src/shared/model/timeline';
import {
  BLOCK_COLUMNS,
  BLOCK_ROWS,
  crossfadeGains,
  transitionAt,
  transitionMix,
} from '../../src/renderer/src/features/program/transition-mix';

describe('transition mix', () => {
  it('dissolves from all outgoing to all incoming', () => {
    expect(transitionMix('dissolve', 0).to?.alpha).toBe(0);
    expect(transitionMix('dissolve', 0.25).to?.alpha).toBe(0.25);
    expect(transitionMix('dissolve', 1).to?.alpha).toBe(1);
  });

  it('dips to a colour at the cut and back out', () => {
    const before = transitionMix('dipBlack', 0.25);
    expect(before.from).not.toBeNull();
    expect(before.to).toBeNull();
    expect(before.overlay).toEqual({ colour: '#000', alpha: 0.5 });
    expect(transitionMix('dipWhite', 0.5).overlay).toEqual({ colour: '#fff', alpha: 1 });
    const after = transitionMix('dipWhite', 0.75);
    expect(after.from).toBeNull();
    expect(after.overlay?.alpha).toBe(0.5);
  });

  it('flashes white only around the cut', () => {
    expect(transitionMix('flash', 0.5).overlay?.alpha).toBe(1);
    expect(transitionMix('flash', 0.1).overlay?.alpha).toBe(0);
    expect(transitionMix('flash', 0.9).overlay?.alpha).toBe(0);
  });

  it('zooms into the outgoing picture and settles out of the incoming one', () => {
    expect(transitionMix('zoom', 0).from).toEqual({ alpha: 1, scale: 1, blur: 0 });
    expect(transitionMix('zoom', 0.49).from?.scale).toBeGreaterThan(1.5);
    expect(transitionMix('zoom', 0.51).to?.scale).toBeGreaterThan(1.5);
    expect(transitionMix('zoom', 1).to).toEqual({ alpha: 1, scale: 1, blur: 0 });
  });

  it('reveals every block exactly once, in a fixed order', () => {
    const count = BLOCK_COLUMNS * BLOCK_ROWS;
    expect(transitionMix('blocks', 0).blocks).toEqual([]);
    const half = transitionMix('blocks', 0.5).blocks ?? [];
    expect(Math.abs(half.length - count / 2)).toBeLessThanOrEqual(1); // evenly spread
    const all = transitionMix('blocks', 1.0001).blocks ?? [];
    expect([...all].sort((a, b) => a - b)).toEqual(Array.from({ length: count }, (_, i) => i));
    expect(transitionMix('blocks', 0.5).blocks).toEqual(half); // the same every time
  });

  it('crossfades sound at equal power (no dip in the middle)', () => {
    const middle = crossfadeGains(0.5);
    expect(middle.from ** 2 + middle.to ** 2).toBeCloseTo(1, 10);
    expect(crossfadeGains(0)).toEqual({ from: 1, to: 0 });
  });
});

describe('transitionAt', () => {
  const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
  const clip = (id: number, start: number, extra: Partial<Clip> = {}): Clip => ({
    id: uuid(id),
    trackId: uuid(2),
    mediaId: uuid(9),
    start: toFrames(start),
    duration: toFrames(30),
    sourceIn: toFrames(30),
    linkId: null,
    ...extra,
  });
  const sequence: SequenceTimeline = {
    sequence: {
      id: uuid(1),
      name: 'S',
      width: 1920,
      height: 1080,
      frameRate: { num: 30, den: 1 },
      sampleRate: 48_000,
      createdAt: '2026-12-10T00:00:00.000Z',
    },
    tracks: [],
    clips: [
      clip(10, 0),
      clip(11, 30, { transition: { kind: 'dissolve', duration: toFrames(10) } }),
    ],
    markers: [],
    texts: [],
  };

  it('finds the transition around a cut, with its progress', () => {
    expect(transitionAt(sequence, uuid(2), 24)).toBeNull();
    const start = transitionAt(sequence, uuid(2), 25);
    expect(start?.outgoing.id).toBe(uuid(10));
    expect(start?.incoming.id).toBe(uuid(11));
    expect(start?.progress).toBeCloseTo(0.05, 10);
    expect(transitionAt(sequence, uuid(2), 34)?.progress).toBeCloseTo(0.95, 10);
    expect(transitionAt(sequence, uuid(2), 35)).toBeNull();
  });
});
