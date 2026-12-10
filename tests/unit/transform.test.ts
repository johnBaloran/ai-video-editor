import { describe, expect, it } from 'vitest';

import { fillTransform, placement, shapesDiffer } from '../../src/shared/timeline/transform';

const LANDSCAPE = { width: 1920, height: 1080 };
const VERTICAL = { width: 1080, height: 1920 };

describe('clip placement', () => {
  it('fits and centres by default, keeping the picture’s shape', () => {
    // 16:9 in 9:16: full width, a thin strip in the middle.
    expect(placement(LANDSCAPE, VERTICAL, undefined)).toEqual({
      left: 0,
      top: (1920 - 607.5) / 2,
      width: 1080,
      height: 607.5,
    });
    expect(placement(LANDSCAPE, LANDSCAPE, undefined)).toEqual({
      left: 0,
      top: 0,
      width: 1920,
      height: 1080,
    });
  });

  it('fills a vertical frame with landscape footage, cropping the sides', () => {
    const fill = fillTransform(LANDSCAPE, VERTICAL);
    const rect = placement(LANDSCAPE, VERTICAL, fill);
    expect(rect.height).toBeCloseTo(1920, 0);
    expect(rect.width).toBeCloseTo(3413.3, 0);
    expect(rect.left + rect.width / 2).toBeCloseTo(540, 5); // still centred
    expect(fillTransform(LANDSCAPE, LANDSCAPE)).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('moves by fractions of the frame', () => {
    const rect = placement(LANDSCAPE, VERTICAL, { scale: 1, x: 0.25, y: -0.1 });
    expect(rect.left).toBe(270);
    expect(rect.top).toBeCloseTo((1920 - 607.5) / 2 - 192, 5);
  });

  it('tells when shapes differ enough to fill', () => {
    expect(shapesDiffer(LANDSCAPE, VERTICAL)).toBe(true);
    expect(shapesDiffer({ width: 1440, height: 1080 }, LANDSCAPE)).toBe(true);
    expect(shapesDiffer({ width: 3840, height: 2160 }, LANDSCAPE)).toBe(false);
    expect(shapesDiffer({ width: 1080, height: 1350 }, VERTICAL)).toBe(true);
  });
});
