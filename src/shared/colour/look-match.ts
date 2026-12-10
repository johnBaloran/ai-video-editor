/**
 * Look match: a starting grade that brings a clip's measured colour to a reference shot's — no
 * AI, just the measurements and our own grade maths. Exposure, white balance and saturation are
 * fitted so the graded average lands on the reference's, then eased back a little: a starting
 * point to refine by eye, not a copy.
 */
import { z } from 'zod';

import { gradePixel, NEUTRAL_COLOUR } from './grade';
import type { ColourParams, Rgb } from './grade';

const Unit = z.number().min(0).max(1);

/** Average look of a stretch of picture (what the reference analysis measures per shot). */
export const LookStatsSchema = z
  .object({
    brightness: Unit,
    saturation: Unit,
    colour: z.object({ r: Unit, g: Unit, b: Unit }).readonly(),
  })
  .readonly();
export type LookStats = z.infer<typeof LookStatsSchema>;

/** How much of the full correction to apply (a gentle starting point). */
const EASE_BACK = 0.85;

const rgbOf = (stats: LookStats): Rgb => [stats.colour.r, stats.colour.g, stats.colour.b];
const error = (a: Rgb, b: Rgb): number =>
  (a[0] - b[0]) ** 2 + 2 * (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** Durations-weighted average of several shots' looks (e.g. a whole reference reel). */
export function averageLook(
  shots: readonly (LookStats & { readonly duration: number })[],
): LookStats {
  const summed = shots.reduce((sum, shot) => sum + shot.duration, 0);
  const total = summed > 0 ? summed : 1;
  const mean = (pick: (shot: LookStats) => number): number =>
    shots.reduce((sum, shot) => sum + pick(shot) * shot.duration, 0) / total;
  return {
    brightness: mean((shot) => shot.brightness),
    saturation: mean((shot) => shot.saturation),
    colour: {
      r: mean((shot) => shot.colour.r),
      g: mean((shot) => shot.colour.g),
      b: mean((shot) => shot.colour.b),
    },
  };
}

export function matchLook(clip: LookStats, target: LookStats): ColourParams {
  // Saturation from the measured ratio (a grey average can't show it), limited to ±50.
  const saturation =
    clip.saturation < 0.02
      ? 0
      : Math.max(-50, Math.min(50, (target.saturation / clip.saturation - 1) * 100));
  // Exposure, temperature and tint: coordinate descent on our own grade of the clip's average.
  let params: ColourParams = { ...NEUTRAL_COLOUR, saturation: 0 };
  const goal = rgbOf(target);
  const source = rgbOf(clip);
  const fields = [
    ['exposure', -2, 2, 0.5],
    ['temperature', -100, 100, 15],
    ['tint', -40, 40, 10],
  ] as const;
  const steps: Record<string, number> = { exposure: 0.5, temperature: 15, tint: 10 };
  for (let round = 0; round < 40; round++) {
    for (const [field, min, max] of fields) {
      const step = steps[field] ?? 1;
      const here = error(gradePixel(params, source), goal);
      let best = params;
      let bestError = here;
      for (const direction of [-1, 1]) {
        const value = Math.min(max, Math.max(min, params[field] + direction * step));
        const candidate = { ...params, [field]: value };
        const candidateError = error(gradePixel(candidate, source), goal);
        if (candidateError < bestError) {
          best = candidate;
          bestError = candidateError;
        }
      }
      if (best === params) {
        steps[field] = step / 2;
      }
      params = best;
    }
  }
  const ease = (value: number, places: number): number =>
    Number((value * EASE_BACK).toFixed(places));
  return {
    ...NEUTRAL_COLOUR,
    exposure: ease(params.exposure, 2),
    temperature: Math.round(params.temperature * EASE_BACK),
    tint: Math.round(params.tint * EASE_BACK),
    saturation: Math.round(saturation * EASE_BACK),
  };
}
