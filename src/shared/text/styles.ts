/** Fonts that ship with macOS, the built-in text styles, and styles the user saves. */
import { z } from 'zod';

import { TextStyleSchema } from '../model/timeline';
import type { TextStyle } from '../model/timeline';

export const FONTS = [
  'Helvetica Neue',
  'Avenir Next',
  'Futura',
  'Gill Sans',
  'Optima',
  'Georgia',
  'Baskerville',
  'Didot',
  'American Typewriter',
  'Menlo',
  'Impact',
  'Marker Felt',
  'Chalkboard SE',
] as const;

const base: TextStyle = {
  font: 'Helvetica Neue',
  size: 0.07,
  weight: 700,
  italic: false,
  colour: '#ffffff',
  outline: 0,
  outlineColour: '#000000',
  box: '#000000',
  boxOpacity: 0,
  shadow: true,
  align: 'center',
  x: 0.5,
  y: 0.5,
  maxWidth: 0.85,
  uppercase: false,
};

export interface TextStylePreset {
  readonly id: string;
  readonly name: string;
  readonly style: TextStyle;
}

export const TEXT_STYLES: readonly TextStylePreset[] = [
  { id: 'title', name: 'Title', style: { ...base, size: 0.1, font: 'Avenir Next' } },
  { id: 'subtitle', name: 'Subtitle', style: { ...base, size: 0.05, weight: 400, y: 0.62 } },
  {
    id: 'caption',
    name: 'Caption',
    style: {
      ...base,
      size: 0.05,
      weight: 600,
      y: 0.82,
      box: '#000000',
      boxOpacity: 0.55,
      shadow: false,
    },
  },
  {
    id: 'lower-third',
    name: 'Lower third',
    style: { ...base, size: 0.045, weight: 600, align: 'left', x: 0.32, y: 0.82, maxWidth: 0.55 },
  },
  {
    id: 'bold-reel',
    name: 'Bold reel',
    style: {
      ...base,
      font: 'Impact',
      size: 0.09,
      weight: 400,
      uppercase: true,
      outline: 0.12,
      shadow: false,
    },
  },
  {
    id: 'minimal',
    name: 'Minimal',
    style: { ...base, font: 'Avenir Next', size: 0.04, weight: 400, shadow: false, y: 0.9 },
  },
];

export const DEFAULT_TEXT_STYLE: TextStyle = TEXT_STYLES[0]?.style ?? base;

/** A text style the user saved by name (app-wide, so every project has it). */
export const SavedTextStyleSchema = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(60),
    style: TextStyleSchema,
    createdAt: z.iso.datetime(),
  })
  .readonly();
export type SavedTextStyle = z.infer<typeof SavedTextStyleSchema>;
