/**
 * Style profile: what was measured about one reference reel. Everything here is
 * computed locally (FFmpeg + our own code), with no AI. Positions are in the reference's own
 * frames (its frame rate is stored alongside).
 */
import { z } from 'zod';

import { RationalSchema } from '../time';

const Frame = z.number().int().nonnegative();
const Unit = z.number().min(0).max(1);

export const ShotSchema = z
  .object({
    /** First frame of the shot. */
    start: Frame,
    duration: Frame.refine((value) => value >= 1, 'Shots are at least one frame long'),
    /** Average luma, 0 (black) – 1 (white). */
    brightness: Unit,
    /** Average saturation, 0 (grey) – 1 (very saturated). */
    saturation: Unit,
    /** Average colour of the shot (sRGB-ish, 0–1), for display and look matching. */
    colour: z.object({ r: Unit, g: Unit, b: Unit }).readonly(),
    /** Average frame-to-frame change inside the shot (0 = still). Absent in older analyses. */
    motion: z.number().min(0).max(100).optional(),
  })
  .readonly();
export type Shot = z.infer<typeof ShotSchema>;

export const StyleProfileSchema = z
  .object({
    version: z.literal(1),
    analysedAt: z.iso.datetime(),
    frameRate: RationalSchema,
    durationFrames: Frame,
    /** Display size (rotation applied). */
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    shots: z.array(ShotSchema).min(1).readonly(),
    pacing: z
      .object({
        shotCount: z.number().int().positive(),
        meanSeconds: z.number().nonnegative(),
        medianSeconds: z.number().nonnegative(),
        minSeconds: z.number().nonnegative(),
        maxSeconds: z.number().nonnegative(),
        cutsPerMinute: z.number().nonnegative(),
      })
      .readonly(),
    /** Null when the reference has no sound. */
    audio: z
      .object({
        /** Integrated loudness (EBU R128), null when too short or silent to measure. */
        loudnessLufs: z.number().nullable(),
        /** Silent stretches, in reference frames. */
        silences: z.array(z.object({ start: Frame, end: Frame }).readonly()).readonly(),
        /** Share of the running time that isn't silent, 0–1. */
        audibleRatio: Unit,
      })
      .readonly()
      .nullable(),
  })
  .readonly();
export type StyleProfile = z.infer<typeof StyleProfileSchema>;
