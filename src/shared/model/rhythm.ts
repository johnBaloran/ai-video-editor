/**
 * Tempo and beat grid of a media item's sound, from our own beat tracker. Beat times
 * are exact integer microseconds from the start of the media, like `durationUs`, and are
 * converted to frames only when used on a timeline.
 */
import { z } from 'zod';

export const RhythmSchema = z
  .object({
    version: z.literal(1),
    analysedAt: z.iso.datetime(),
    /** Null when there wasn't enough rhythmic sound to measure. */
    bpm: z.number().positive().max(400).nullable(),
    beatsUs: z.array(z.number().int().nonnegative()).readonly(),
    /** 0–1: how clearly the sound repeats at that tempo. */
    confidence: z.number().min(0).max(1),
    /** Loudness (dBFS) every 0.5 s, for finding the song's sections (absent in older analyses). */
    energyDb: z.array(z.number()).max(40_000).readonly().optional(),
  })
  .readonly();
export type Rhythm = z.infer<typeof RhythmSchema>;

/** What the beat tracker returns (validated when it crosses back from the worker thread). */
export const BeatAnalysisSchema = z
  .object({
    bpm: z.number().nullable(),
    beats: z.array(z.number()).readonly(),
    confidence: z.number(),
  })
  .readonly();

/**
 * Share of a reference's cuts that land on a beat (within half a frame either side, or 40 ms,
 * whichever is larger). Null without cuts or beats.
 */
export function cutsOnBeat(
  cutSeconds: readonly number[],
  beatsUs: readonly number[],
  frameSeconds: number,
): number | null {
  if (cutSeconds.length === 0 || beatsUs.length === 0) {
    return null;
  }
  const tolerance = Math.max(0.04, frameSeconds / 2);
  const beats = beatsUs.map((us) => us / 1_000_000);
  const onBeat = cutSeconds.filter((cut) =>
    beats.some((beat) => Math.abs(beat - cut) <= tolerance),
  );
  return onBeat.length / cutSeconds.length;
}
