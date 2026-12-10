import { describe, expect, it } from 'vitest';

import {
  applyLut,
  ColourParamsSchema,
  compileLut,
  cubeFile,
  gradePixel,
  NEUTRAL_COLOUR,
} from '../../src/shared/colour/grade';
import type { ColourParams, Rgb } from '../../src/shared/colour/grade';

const grade = (changes: Partial<ColourParams>, rgb: Rgb): Rgb =>
  gradePixel({ ...NEUTRAL_COLOUR, ...changes }, rgb);
const luma = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const spread = ([r, g, b]: Rgb): number => Math.max(r, g, b) - Math.min(r, g, b);
const GREY: Rgb = [0.46, 0.46, 0.46];

describe('colour grade', () => {
  it('leaves the picture untouched when neutral, through the LUT too', () => {
    const lut = compileLut(NEUTRAL_COLOUR);
    for (const rgb of [
      [0, 0, 0],
      [1, 1, 1],
      [0.2, 0.55, 0.9],
      [0.731, 0.12, 0.404],
    ] as const) {
      expect(gradePixel(NEUTRAL_COLOUR, rgb)).toEqual(rgb);
      applyLut(lut, rgb).forEach((v, i) => {
        expect(v).toBeCloseTo(rgb[i] ?? 0, 5);
      });
    }
  });

  it('exposure works in stops; brightness and contrast move midtones, not black', () => {
    expect(luma(grade({ exposure: 1 }, GREY))).toBeGreaterThan(0.58);
    expect(luma(grade({ exposure: -1 }, GREY))).toBeLessThan(0.4);
    expect(luma(grade({ brightness: 50 }, GREY))).toBeGreaterThan(0.5);
    expect(grade({ brightness: 50 }, [0, 0, 0])).toEqual([0, 0, 0]);
    expect(luma(grade({ contrast: 50 }, [0.2, 0.2, 0.2]))).toBeLessThan(0.2);
    expect(luma(grade({ contrast: 50 }, [0.7, 0.7, 0.7]))).toBeGreaterThan(0.7);
  });

  it('never clips hard: bright highlights roll off below white', () => {
    const [r] = grade({ exposure: 1 }, [0.85, 0.85, 0.85]);
    expect(r).toBeGreaterThan(0.9);
    expect(r).toBeLessThan(1);
    expect(grade({ highlights: -60 }, [0.95, 0.95, 0.95])[0]).toBeLessThan(0.9);
    expect(grade({ shadows: 60 }, [0.08, 0.08, 0.08])[0]).toBeGreaterThan(0.15);
  });

  it('white balance shifts colour while a grey keeps its brightness', () => {
    const warm = grade({ temperature: 60 }, GREY);
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(luma(warm)).toBeCloseTo(0.46, 1);
    const magenta = grade({ tint: 60 }, GREY);
    expect(magenta[1]).toBeLessThan(magenta[0]);
  });

  it('saturation and vibrance: −100 is greyscale, vibrance favours muted colours', () => {
    expect(spread(grade({ saturation: -100 }, [0.8, 0.3, 0.2]))).toBeCloseTo(0, 6);
    const muted: Rgb = [0.5, 0.45, 0.42];
    const vivid: Rgb = [0.9, 0.2, 0.1];
    const mutedGain = spread(grade({ vibrance: 60 }, muted)) / spread(muted);
    const vividGain = spread(grade({ vibrance: 60 }, vivid)) / spread(vivid);
    expect(mutedGain).toBeGreaterThan(vividGain);
  });

  it('whites and blacks move the end points', () => {
    expect(grade({ blacks: 50 }, [0, 0, 0])[0]).toBeGreaterThan(0.03);
    expect(grade({ whites: -50 }, [1, 1, 1])[0]).toBeLessThan(0.97);
  });

  it('rejects out-of-range values at the boundary', () => {
    expect(() => ColourParamsSchema.parse({ ...NEUTRAL_COLOUR, exposure: 9 })).toThrow();
    expect(() => ColourParamsSchema.parse({ ...NEUTRAL_COLOUR, saturation: 101 })).toThrow();
  });
});

describe('LUT', () => {
  it('writes a .cube file with red changing fastest', () => {
    const lut = compileLut(NEUTRAL_COLOUR, 2);
    const lines = cubeFile(lut, 2).trim().split('\n');
    expect(lines.slice(0, 3)).toEqual(['LUT_3D_SIZE 2', 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1']);
    expect(lines.slice(3)).toEqual([
      '0.000000 0.000000 0.000000',
      '1.000000 0.000000 0.000000',
      '0.000000 1.000000 0.000000',
      '1.000000 1.000000 0.000000',
      '0.000000 0.000000 1.000000',
      '1.000000 0.000000 1.000000',
      '0.000000 1.000000 1.000000',
      '1.000000 1.000000 1.000000',
    ]);
  });

  it('looks up between grid points to within a level of the exact grade', () => {
    const params = { ...NEUTRAL_COLOUR, exposure: 0.5, temperature: 30, saturation: 20 };
    const lut = compileLut(params);
    for (const rgb of [
      [0.13, 0.5, 0.77],
      [0.9, 0.33, 0.1],
      [0.46, 0.46, 0.46],
    ] as const) {
      const exact = gradePixel(params, rgb);
      applyLut(lut, rgb).forEach((v, i) => {
        expect(Math.abs(v - (exact[i] ?? 0)) * 255).toBeLessThan(1);
      });
    }
  });
});
