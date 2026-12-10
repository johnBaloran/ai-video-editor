/**
 * Recipes: a reference's structure as an editable list of slots, measured in beats so
 * it can be laid onto any piece of music. Saved in the project; savable as a template in the app
 * (available in every project).
 */
import { z } from 'zod';

import type { Rhythm } from './rhythm';
import type { StyleProfile } from './style-profile';

export const TRANSITIONS = ['cut'] as const;
export const TransitionSchema = z.enum(TRANSITIONS);

export const RecipeNameSchema = z.string().trim().min(1, 'Name the recipe').max(120);

export const RecipeSlotSchema = z
  .object({
    /** Length in beats of the music (halves allowed). Null: use seconds (no beat known). */
    beats: z
      .number()
      .positive()
      .max(64)
      .refine((value) => Number.isInteger(value * 2), 'Use whole or half beats')
      .nullable(),
    /** Length in the reference, in seconds (used when beats is null, and for display). */
    seconds: z.number().positive().max(600),
    transition: TransitionSchema,
    /** What to put here, e.g. "wide establishing", "close-up on the beat drop". */
    note: z.string().max(500),
    /** The reference shot's average colour (a hint for picking footage), 0–1. */
    colour: z
      .object({
        r: z.number().min(0).max(1),
        g: z.number().min(0).max(1),
        b: z.number().min(0).max(1),
      })
      .readonly()
      .nullable(),
  })
  .readonly();
export type RecipeSlot = z.infer<typeof RecipeSlotSchema>;

export const RecipeSchema = z
  .object({
    version: z.literal(1),
    name: RecipeNameSchema,
    /** Output format of sequences generated from it (the reference's shape, e.g. 1080×1920). */
    width: z.number().int().min(16).max(8192),
    height: z.number().int().min(16).max(8192),
    /** Tempo of the reference, when known (for showing beats as seconds). */
    sourceBpm: z.number().positive().max(400).nullable(),
    /**
     * close: keep the reference's slot pattern exactly. loose: keep its feel but fit the music —
     * whole beats, cuts near a bar line land on it, and the pattern repeats until the song ends.
     */
    match: z.enum(['close', 'loose']).default('close'),
    slots: z.array(RecipeSlotSchema).min(1).max(500).readonly(),
  })
  .readonly();
export type Recipe = z.infer<typeof RecipeSchema>;

export const StoredRecipeSchema = z
  .object({ id: z.uuid(), recipe: RecipeSchema, createdAt: z.iso.datetime() })
  .readonly();
export type StoredRecipe = z.infer<typeof StoredRecipeSchema>;

/** Rounds to the nearest half beat, at least half a beat. */
export function toHalfBeats(beats: number): number {
  return Math.max(0.5, Math.round(beats * 2) / 2);
}

/** Even dimensions no larger than 1920 on the long side, keeping the reference's shape. */
function outputSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, 1920 / Math.max(width, height));
  const even = (value: number): number => Math.max(16, Math.round((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** One slot per reference shot; lengths in half beats when the reference's tempo is known. */
export function recipeFromProfile(
  name: string,
  profile: StyleProfile,
  rhythm: Rhythm | null,
): Recipe {
  const fps = profile.frameRate.num / profile.frameRate.den;
  const bpm = rhythm?.bpm ?? null;
  return {
    version: 1,
    name,
    ...outputSize(profile.width, profile.height),
    sourceBpm: bpm,
    match: 'close',
    slots: profile.shots.map((shot) => {
      const seconds = Number((shot.duration / fps).toFixed(3));
      return {
        beats: bpm === null ? null : toHalfBeats((seconds * bpm) / 60),
        seconds,
        transition: 'cut',
        note: '',
        colour: shot.colour,
      };
    }),
  };
}

/** A slot's length in seconds at `bpm` (its beats), or its own seconds without a tempo. */
export function slotSeconds(slot: RecipeSlot, bpm: number | null): number {
  return slot.beats !== null && bpm !== null ? (slot.beats * 60) / bpm : slot.seconds;
}
