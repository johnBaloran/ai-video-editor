/**
 * Starting looks and saved grade presets. Looks are deliberately gentle — a starting point to
 * fine-tune, never a heavy filter: no crushed shadows, clipped highlights or loud saturation
 * (the look tests check this for every one).
 */
import { z } from 'zod';

import { ColourParamsSchema, NEUTRAL_COLOUR } from './grade';
import type { ColourParams } from './grade';

export interface Look {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly colour: ColourParams;
}

const look = (
  id: string,
  name: string,
  description: string,
  changes: Partial<ColourParams>,
): Look => ({ id, name, description, colour: { ...NEUTRAL_COLOUR, ...changes } });

export const LOOKS: readonly Look[] = [
  look('natural', 'Natural', 'A little depth and colour, true to the scene', {
    contrast: 8,
    highlights: -10,
    shadows: 5,
    vibrance: 10,
  }),
  look('warm-cinematic', 'Warm cinematic', 'Soft warmth with gentle contrast', {
    temperature: 10,
    contrast: 12,
    highlights: -15,
    shadows: 5,
    saturation: -5,
    vibrance: 8,
  }),
  look('moody', 'Moody cinematic', 'Darker and quieter colour, highlights held back', {
    exposure: -0.2,
    contrast: 18,
    highlights: -25,
    shadows: -5,
    blacks: 6,
    temperature: -3,
    saturation: -20,
  }),
  look('cool-night', 'Cool nighttime', 'Blue-leaning and low, for evening scenes', {
    exposure: -0.3,
    temperature: -17,
    tint: 5,
    contrast: 15,
    highlights: -10,
    saturation: -15,
  }),
  look('golden-hour', 'Golden-hour warmth', 'Warm light with open shadows', {
    temperature: 20,
    tint: 6,
    contrast: 6,
    highlights: -15,
    shadows: 10,
    vibrance: 15,
  }),
  look('muted', 'Muted natural', 'Softer colour and a slightly faded black', {
    contrast: -5,
    highlights: -10,
    blacks: 8,
    saturation: -25,
    vibrance: -10,
  }),
  look(
    'high-contrast',
    'High-contrast cinematic',
    'Punchy contrast that keeps detail at both ends',
    {
      contrast: 65,
      highlights: -15,
      shadows: 5,
      whites: 5,
      blacks: -10,
      saturation: -5,
    },
  ),
];

export const PresetNameSchema = z.string().trim().min(1, 'Name the preset').max(60);

/** A grade the user saved by name; kept app-wide, so it's available in every project. */
export const GradePresetSchema = z
  .object({
    id: z.uuid(),
    name: PresetNameSchema,
    colour: ColourParamsSchema,
    createdAt: z.iso.datetime(),
  })
  .readonly();
export type GradePreset = z.infer<typeof GradePresetSchema>;
