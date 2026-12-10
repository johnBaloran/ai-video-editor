import { describe, expect, it } from 'vitest';

import {
  applyHsl,
  bandAt,
  evalCurve,
  NEUTRAL_WHEEL,
  STRAIGHT,
} from '../../src/shared/colour/advanced';
import type { Hsl } from '../../src/shared/colour/advanced';
import {
  ColourParamsSchema,
  gradePixel,
  isNeutral,
  NEUTRAL_COLOUR,
} from '../../src/shared/colour/grade';
import type { Rgb } from '../../src/shared/colour/grade';

const ZERO = { hue: 0, saturation: 0, lightness: 0 };
const FLAT: Hsl = {
  red: ZERO,
  orange: ZERO,
  yellow: ZERO,
  green: ZERO,
  aqua: ZERO,
  blue: ZERO,
  purple: ZERO,
  magenta: ZERO,
};
const spread = ([r, g, b]: Rgb): number => Math.max(r, g, b) - Math.min(r, g, b);

describe('curves', () => {
  it('pass through their points and never overshoot between them', () => {
    const s = [
      { x: 0, y: 0 },
      { x: 0.25, y: 0.18 },
      { x: 0.75, y: 0.85 },
      { x: 1, y: 1 },
    ];
    expect(evalCurve(s, 0.25)).toBeCloseTo(0.18, 10);
    expect(evalCurve(s, 0.75)).toBeCloseTo(0.85, 10);
    let previous = -1;
    for (let x = 0; x <= 1; x += 0.01) {
      const y = evalCurve(s, x);
      expect(y).toBeGreaterThanOrEqual(previous - 1e-12); // monotone
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
      previous = y;
    }
    expect(evalCurve(STRAIGHT, 0.37)).toBeCloseTo(0.37, 12);
  });

  it('a curves-only grade leaves highlights exactly where they were', () => {
    const lift = {
      ...NEUTRAL_COLOUR,
      curves: {
        master: STRAIGHT,
        red: STRAIGHT,
        green: STRAIGHT,
        blue: [
          { x: 0, y: 0.05 },
          { x: 1, y: 1 },
        ],
      },
    };
    expect(gradePixel(lift, [0.95, 0.95, 1])[0]).toBeCloseTo(0.95, 12); // no soft roll-off
    expect(gradePixel(lift, [0, 0, 0])[2]).toBeCloseTo(0.05, 10); // blue lifted in the blacks
  });
});

describe('HSL', () => {
  it('desaturating greens leaves reds, skin and greys alone', () => {
    const hsl: Hsl = { ...FLAT, green: { hue: 0, saturation: -100, lightness: 0 } };
    expect(spread(applyHsl(hsl, [0.3, 0.7, 0.3]))).toBeLessThan(0.01);
    applyHsl(hsl, [0.8, 0.2, 0.2]).forEach((v, i) => {
      expect(v).toBeCloseTo([0.8, 0.2, 0.2][i] ?? 0, 12);
    });
    const grey: Rgb = [0.5, 0.5, 0.5];
    expect(applyHsl(hsl, grey)).toEqual(grey);
  });

  it('blends between neighbouring bands', () => {
    const hsl: Hsl = { ...FLAT, orange: { hue: 20, saturation: 0, lightness: 0 } };
    expect(bandAt(hsl, 30).hue).toBe(20);
    expect(bandAt(hsl, 45).hue).toBe(10); // half way to yellow
    expect(bandAt(hsl, 200).hue).toBe(0);
  });
});

describe('colour wheels', () => {
  it('lift tints the shadows much more than the highlights', () => {
    const blueShadows = {
      ...NEUTRAL_COLOUR,
      wheels: {
        lift: { hue: 240, amount: 0.8, luma: 0 },
        gamma: NEUTRAL_WHEEL,
        gain: NEUTRAL_WHEEL,
      },
    };
    const dark = gradePixel(blueShadows, [0.1, 0.1, 0.1]);
    const bright = gradePixel(blueShadows, [0.9, 0.9, 0.9]);
    expect(dark[2] - dark[0]).toBeGreaterThan(0.05);
    expect(bright[2] - bright[0]).toBeLessThan((dark[2] - dark[0]) / 3);
  });

  it('neutral wheels, curves and HSL count as no grade, and old grades still parse', () => {
    expect(
      isNeutral({
        ...NEUTRAL_COLOUR,
        wheels: { lift: NEUTRAL_WHEEL, gamma: NEUTRAL_WHEEL, gain: NEUTRAL_WHEEL },
        curves: { master: STRAIGHT, red: STRAIGHT, green: STRAIGHT, blue: STRAIGHT },
      }),
    ).toBe(true);
    expect(ColourParamsSchema.safeParse({ ...NEUTRAL_COLOUR }).success).toBe(true);
  });
});
