/**
 * Things Claude Code can ask the app to do that don't change the edit: transcribe or analyse
 * clips, set what they're spoken in, add to the vocabulary, save descriptions of what it saw.
 * They only read footage and write the project's own data. By default the user allows or denies
 * each in the Assistant panel; they can choose to let them run straight away.
 */
import { z } from 'zod';

import { TranscriptionLanguageSchema, VOCABULARY_MAX } from '../transcription';

const MediaIds = z.array(z.uuid()).min(1).max(50).readonly();

export const DescriptionInputSchema = z
  .object({
    /** The media's own frames. */
    from: z.number().int().min(0),
    to: z.number().int().min(0),
    text: z.string().trim().min(1).max(500),
  })
  .readonly();

export const JobRequestSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('transcribe'),
      mediaIds: MediaIds,
      /** Sets the clips' language first (remembered for next time). */
      language: TranscriptionLanguageSchema.optional(),
    })
    .readonly(),
  z.object({ type: z.literal('analyseShots'), mediaIds: MediaIds }).readonly(),
  z
    .object({
      type: z.literal('setLanguage'),
      mediaIds: MediaIds,
      language: TranscriptionLanguageSchema,
    })
    .readonly(),
  z
    .object({
      type: z.literal('addVocabulary'),
      words: z.array(z.string().trim().min(1).max(60)).min(1).max(50).readonly(),
    })
    .readonly(),
  z
    .object({
      type: z.literal('saveDescriptions'),
      mediaId: z.uuid(),
      descriptions: z.array(DescriptionInputSchema).min(1).max(200).readonly(),
    })
    .readonly(),
]);
export type JobRequest = z.infer<typeof JobRequestSchema>;

/** Claude's proposals: wait for the user's approval, or apply as soon as they're valid. */
export const APPLY_MODES = ['review', 'auto'] as const;
export const ApplyModeSchema = z.enum(APPLY_MODES);
export type ApplyMode = z.infer<typeof ApplyModeSchema>;

export const JOB_MODES = ['ask', 'run'] as const;
export const JobModeSchema = z.enum(JOB_MODES);
export type JobMode = z.infer<typeof JobModeSchema>;

export const PendingJobSchema = z
  .object({
    id: z.uuid(),
    /** What it does, in a sentence (e.g. "Transcribe 3 clips (Taglish)"). */
    summary: z.string(),
    /** Which clips, by name. */
    detail: z.string(),
    why: z.string(),
    createdAt: z.iso.datetime(),
    status: z.enum(['waiting', 'allowed', 'denied', 'expired', 'failed']),
    /** What happened, once decided. */
    outcome: z.string().nullable(),
  })
  .readonly();
export type PendingJob = z.infer<typeof PendingJobSchema>;

/** The vocabulary with new words added once each (case-insensitive), within the limit. */
export function addWords(vocabulary: string, words: readonly string[]): string {
  const current = vocabulary
    .split(',')
    .map((word) => word.trim())
    .filter((word) => word !== '');
  const seen = new Set(current.map((word) => word.toLowerCase()));
  const added = [...current];
  for (const word of words) {
    const clean = word.replace(/[,\s]+/g, ' ').trim();
    const next = [...added, clean].join(', ');
    if (clean !== '' && !seen.has(clean.toLowerCase()) && next.length <= VOCABULARY_MAX) {
      added.push(clean);
      seen.add(clean.toLowerCase());
    }
  }
  return added.join(', ');
}
