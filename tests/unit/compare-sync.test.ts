import { describe, expect, it } from 'vitest';

import { referencePosition } from '../../src/renderer/src/features/compare/sync';

const shot = (start: number, duration: number) => ({
  start,
  duration,
  brightness: 0.5,
  saturation: 0.5,
  colour: { r: 0.5, g: 0.5, b: 0.5 },
});
// Reference at 25 fps: shots of 20, 35 and 15 frames.
const shots = [shot(0, 20), shot(20, 35), shot(55, 15)];
// Sequence at 30 fps: slots of 30, 15 and 60 frames.
const slots = [
  { start: 0, duration: 30 },
  { start: 30, duration: 15 },
  { start: 45, duration: 60 },
];
const ref = { num: 25, den: 1 };
const seq = { num: 30, den: 1 };

describe('compare sync', () => {
  it('maps a point in slot n to the same point in shot n', () => {
    expect(referencePosition(0, slots, shots, ref, seq)).toMatchObject({ index: 0, seconds: 0 });
    // Halfway through slot 2 → halfway through shot 2 (frame 37.5 at 25 fps = 1.5 s).
    expect(referencePosition(37.5, slots, shots, ref, seq)?.seconds).toBeCloseTo(1.5);
    expect(referencePosition(45, slots, shots, ref, seq)).toMatchObject({ index: 2, seconds: 2.2 });
  });

  it('plays the reference at shot length ÷ slot length', () => {
    // Shot 1: 0.8 s over a 1 s slot → 0.8×. Shot 2: 1.4 s over 0.5 s → 2.8×.
    expect(referencePosition(0, slots, shots, ref, seq)?.rate).toBeCloseTo(0.8);
    expect(referencePosition(31, slots, shots, ref, seq)?.rate).toBeCloseTo(2.8);
    // Shot 3: 0.6 s over 2 s → 0.3× (within the 0.25–4× range video plays comfortably).
    expect(referencePosition(50, slots, shots, ref, seq)?.rate).toBeCloseTo(0.3);
    const tiny = [{ start: 0, duration: 300 }];
    expect(referencePosition(0, tiny, shots, ref, seq)?.rate).toBe(0.25);
  });

  it('is null outside the slots; repeated slots (loose recipes) follow the pattern again', () => {
    expect(referencePosition(200, slots, shots, ref, seq)).toBeNull();
    expect(referencePosition(50, slots, shots, ref, seq)?.index).toBe(2);
    expect(referencePosition(50, slots, shots.slice(0, 2), ref, seq)?.index).toBe(0);
    expect(referencePosition(50, slots, [], ref, seq)).toBeNull();
  });
});
