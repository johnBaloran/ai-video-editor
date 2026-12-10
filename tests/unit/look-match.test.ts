import { describe, expect, it } from 'vitest';

import { lookArgs } from '../../src/main/media/analyse';
import { gradePixel } from '../../src/shared/colour/grade';
import { averageLook, matchLook } from '../../src/shared/colour/look-match';
import type { LookStats } from '../../src/shared/colour/look-match';

const look = (r: number, g: number, b: number, saturation = 0.3): LookStats => ({
  brightness: 0.2126 * r + 0.7152 * g + 0.0722 * b,
  saturation,
  colour: { r, g, b },
});

describe('look match', () => {
  it('leaves a clip that already matches alone', () => {
    const same = matchLook(look(0.45, 0.45, 0.45), look(0.45, 0.45, 0.45));
    expect([same.exposure, same.temperature, same.tint, same.saturation]).toEqual([0, 0, 0, 0]);
  });

  it('darkens, warms and mutes towards a darker, warmer, more muted reference', () => {
    const fitted = matchLook(look(0.5, 0.5, 0.5, 0.4), look(0.42, 0.36, 0.3, 0.2));
    expect(fitted.exposure).toBeLessThan(0);
    expect(fitted.temperature).toBeGreaterThan(10);
    expect(fitted.saturation).toBeLessThan(-20);
    // The graded average moves most of the way to the reference (eased back, not copied).
    const graded = gradePixel({ ...fitted, saturation: 0 }, [0.5, 0.5, 0.5]);
    expect(graded[0] - graded[2]).toBeGreaterThan(0.05);
    expect(graded[0] - graded[2]).toBeLessThan(0.13);
  });

  it('cools towards a blue reference and stays within gentle limits', () => {
    const fitted = matchLook(look(0.5, 0.48, 0.4), look(0.05, 0.1, 0.9, 1));
    expect(fitted.temperature).toBeLessThan(0);
    expect(Math.abs(fitted.temperature)).toBeLessThanOrEqual(100);
    expect(fitted.saturation).toBeLessThanOrEqual(50);
  });

  it('averages a reel by shot length', () => {
    const reel = averageLook([
      { ...look(1, 0, 0), duration: 3 },
      { ...look(0, 0, 1), duration: 1 },
    ]);
    expect(reel.colour).toEqual({ r: 0.75, g: 0, b: 0.25 });
  });

  it('measures only the part of the clip used, a few frames a second', () => {
    const args = lookArgs('/clip.mov', 12.5, 2);
    expect(args.slice(0, 6)).toEqual(['-ss', '12.500', '-t', '2.000', '-i', '/clip.mov']);
    expect(args.join(' ')).toContain('fps=4');
    expect(args).toContain('-an');
  });
});
