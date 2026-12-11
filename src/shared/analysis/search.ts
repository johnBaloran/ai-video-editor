/**
 * Footage search: notes about moments in clips (from analysis now; descriptions and transcripts
 * later), and turning what someone types into a safe full-text query. Typed words are never
 * passed through as query syntax.
 */
import { z } from 'zod';

import type { FootageAnalysis, Shot } from './shots';

export const NOTE_SOURCES = ['shots', 'description', 'transcript'] as const;
export const NoteSourceSchema = z.enum(NOTE_SOURCES);
export type NoteSource = z.infer<typeof NoteSourceSchema>;

export interface FootageNote {
  /** Source frames, `to` exclusive. */
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export const StoredNoteSchema = z
  .object({
    id: z.number().int(),
    source: NoteSourceSchema,
    from: z.number().int().min(0),
    to: z.number().int().min(0),
    text: z.string(),
  })
  .readonly();
export type StoredNote = z.infer<typeof StoredNoteSchema>;

export const SearchHitSchema = z
  .object({
    mediaId: z.uuid(),
    source: NoteSourceSchema,
    from: z.number().int().min(0),
    to: z.number().int().min(0),
    text: z.string(),
  })
  .readonly();
export type SearchHit = z.infer<typeof SearchHitSchema>;

/** Everyday words for what analysis found, so people can search the way they talk. */
function shotWords(shot: Shot): string[] {
  const words: string[] = [];
  switch (shot.direction) {
    case 'still':
      words.push('still static locked-off tripod');
      break;
    case 'left':
      words.push('pans right pan panning camera moves right moving');
      break;
    case 'right':
      words.push('pans left pan panning camera moves left moving');
      break;
    case 'up':
      words.push('tilts down tilt tilting camera moves down moving');
      break;
    case 'down':
      words.push('tilts up tilt tilting camera moves up moving');
      break;
  }
  if (shot.speed > 0.3) {
    words.push('fast quick whip');
  }
  words.push(
    shot.shake < 0.2
      ? 'steady stable smooth'
      : shot.shake < 0.5
        ? 'some shake handheld'
        : 'shaky handheld wobbly',
  );
  if (shot.brightness < 60) {
    words.push('dark low light night dim');
  } else if (shot.brightness > 190) {
    words.push('bright overexposed sunny');
  }
  words.push(shot.sharpness < 0.35 ? 'soft blurry out of focus' : 'sharp crisp detailed');
  return words;
}

/** Search notes for a clip's analysis: one per shot, plus its cut points. */
export function shotNotes(analysis: FootageAnalysis): FootageNote[] {
  return [
    ...analysis.shots.map((shot) => ({
      from: shot.from,
      to: shot.to,
      text: `shot ${shotWords(shot).join(' ')}`,
    })),
    ...analysis.wipes.map((wipe) => ({
      from: wipe.from,
      to: wipe.to,
      text: 'lens covered hand over lens wipe hidden cut',
    })),
    ...analysis.shots.flatMap((shot) =>
      shot.motionPeak === null
        ? []
        : [
            {
              from: shot.motionPeak,
              to: shot.motionPeak + 1,
              text: 'fastest move action peak cut on action',
            },
          ],
    ),
  ];
}

/** Words that say nothing about the footage ("find me clips with…"). */
const FILLER = new Set(
  'a an and any are at be clip clips find footage for from get give in is it me of on or please show shots some that the there these this those to video videos where which with'.split(
    ' ',
  ),
);

/**
 * A full-text query from what someone typed: every meaningful word must match (as a word start),
 * each one quoted so nothing typed can act as query syntax. Null when nothing is left to search.
 */
export function searchQuery(typed: string): string | null {
  const words = typed
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0 && !FILLER.has(word))
    .slice(0, 12);
  return words.length === 0 ? null : words.map((word) => `"${word}"*`).join(' AND ');
}
