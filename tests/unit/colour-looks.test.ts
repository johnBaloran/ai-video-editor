import { describe, expect, it } from 'vitest';

import { ColourParamsSchema, gradePixel, isNeutral } from '../../src/shared/colour/grade';
import type { Rgb } from '../../src/shared/colour/grade';
import { LOOKS } from '../../src/shared/colour/looks';

const luma = ([r, g, b]: Rgb): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const chroma = ([r, g, b]: Rgb): number => Math.max(r, g, b) - Math.min(r, g, b);

// Colours from everyday footage (display RGB, 0–1).
const SHADOW: Rgb = [0.06, 0.06, 0.06];
const HIGHLIGHT: Rgb = [0.94, 0.94, 0.94];
const SKIN: Rgb = [0.78, 0.57, 0.47];
const FOLIAGE: Rgb = [0.35, 0.5, 0.2];

describe('starting looks', () => {
  it('are the seven from the brief, valid and distinct, with Natural first', () => {
    expect(LOOKS.map((look) => look.name)).toEqual([
      'Natural',
      'Warm cinematic',
      'Moody cinematic',
      'Cool nighttime',
      'Golden-hour warmth',
      'Muted natural',
      'High-contrast cinematic',
    ]);
    expect(new Set(LOOKS.map((look) => look.id)).size).toBe(7);
    for (const look of LOOKS) {
      expect(ColourParamsSchema.safeParse(look.colour).success).toBe(true);
      expect(isNeutral(look.colour)).toBe(false);
    }
  });

  it.each(LOOKS.map((look) => [look.name, look] as const))(
    '%s stays gentle: no crushed shadows, clipped highlights or loud colour',
    (_name, look) => {
      // Shadow detail survives (not pushed to black) and highlights keep headroom.
      expect(luma(gradePixel(look.colour, SHADOW))).toBeGreaterThan(0.02);
      expect(Math.max(...gradePixel(look.colour, HIGHLIGHT))).toBeLessThan(0.985);
      // Skin keeps a believable colour: hue order holds, saturation moves at most ~30%.
      const skin = gradePixel(look.colour, SKIN);
      expect(skin[0]).toBeGreaterThan(skin[1]);
      expect(skin[1]).toBeGreaterThan(skin[2]);
      expect(chroma(skin) / chroma(SKIN)).toBeGreaterThan(0.6);
      expect(chroma(skin) / chroma(SKIN)).toBeLessThan(1.3);
      // Nothing becomes a neon filter.
      expect(chroma(gradePixel(look.colour, FOLIAGE))).toBeLessThan(chroma(FOLIAGE) * 1.35);
    },
  );
});
