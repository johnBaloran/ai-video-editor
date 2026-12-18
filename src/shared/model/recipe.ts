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

/** How much the camera (or what's in frame) moves in a shot — a filming hint. */
export const CAMERA_HINTS = ['steady', 'slow', 'fast'] as const;
export type CameraHint = (typeof CAMERA_HINTS)[number];

/**
 * Motion score → camera hint. Calibrated on real footage: a frozen frame scores 0, gimbal
 * shots walking slowly through a forest 0.02–0.08, a fast pan ~0.5.
 */
export function cameraHint(motion: number | undefined): CameraHint | null {
  if (motion === undefined) {
    return null;
  }
  return motion < 0.015 ? 'steady' : motion < 0.2 ? 'slow' : 'fast';
}

export const RECIPE_SHAPES = ['footage', 'reference'] as const;
export type RecipeShape = (typeof RECIPE_SHAPES)[number];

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
    /** How much the reference shot moves: a hint for filming it (null when unknown). */
    camera: z.enum(CAMERA_HINTS).nullable().default(null),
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
    /** The reference's shape (e.g. 1080×1920), used when `shape` is 'reference'. */
    width: z.number().int().min(16).max(8192),
    height: z.number().int().min(16).max(8192),
    /**
     * Shape of generated sequences: the footage's (default — a landscape reel stays landscape even
     * when the reference was vertical) or the reference's width × height above.
     */
    shape: z.enum(RECIPE_SHAPES).default('footage'),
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

/** Even dimensions no larger than 1920 on the long side, keeping the shape. */
export function outputSize(width: number, height: number): { width: number; height: number } {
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
    shape: 'footage',
    sourceBpm: bpm,
    match: 'close',
    slots: profile.shots.map((shot) => {
      const seconds = Number((shot.duration / fps).toFixed(3));
      return {
        beats: bpm === null ? null : toHalfBeats((seconds * bpm) / 60),
        seconds,
        transition: 'cut',
        note: '',
        camera: cameraHint(shot.motion),
        colour: shot.colour,
      };
    }),
  };
}

/** A slot's length in seconds at `bpm` (its beats), or its own seconds without a tempo. */
export function slotSeconds(slot: RecipeSlot, bpm: number | null): number {
  return slot.beats !== null && bpm !== null ? (slot.beats * 60) / bpm : slot.seconds;
}

export interface ShotListShot {
  readonly number: number;
  readonly seconds: number;
  readonly beats: number | null;
  readonly note: string;
  readonly camera: CameraHint | null;
}

export interface ShotList {
  /** The distinct shots to film (a loose recipe repeats them to fill the song). */
  readonly shots: readonly ShotListShot[];
  readonly patternSeconds: number;
  /** How many times the pattern plays over the music (1 for close, or without music). */
  readonly plays: number;
  readonly musicSeconds: number | null;
  /** Film each shot at least this long, to leave room to choose the best part. */
  readonly filmAtLeastSeconds: number;
}

/**
 * What to film for a recipe and a piece of music (no AI): each shot's length at the music's
 * tempo, its note and camera hint, and how the pattern covers the song.
 */
export function shotList(
  recipe: Recipe,
  music: { readonly bpm: number | null; readonly seconds: number } | null,
): ShotList {
  const bpm = music?.bpm ?? null;
  // Loose fits shots to whole beats of the song (as generation does), so list those lengths.
  const fitted = (slot: RecipeSlot): RecipeSlot =>
    recipe.match === 'loose' && bpm !== null
      ? { ...slot, beats: Math.max(1, Math.round(slot.beats ?? (slot.seconds * bpm) / 60)) }
      : slot;
  const shots = recipe.slots.map(fitted).map((slot, index) => ({
    number: index + 1,
    seconds: Number(slotSeconds(slot, bpm).toFixed(2)),
    beats: slot.beats,
    note: slot.note,
    camera: slot.camera,
  }));
  const patternSeconds = Number(shots.reduce((sum, shot) => sum + shot.seconds, 0).toFixed(2));
  const plays =
    recipe.match === 'loose' && music !== null && patternSeconds > 0
      ? Number((music.seconds / patternSeconds).toFixed(1))
      : 1;
  const longest = Math.max(...shots.map((shot) => shot.seconds));
  return {
    shots,
    patternSeconds,
    plays,
    musicSeconds: music?.seconds ?? null,
    // Twice the longest slot, at least 3 s: handles, and a choice of moments.
    filmAtLeastSeconds: Number(Math.max(3, longest * 2).toFixed(1)),
  };
}

const CAMERA_WORDS: Readonly<Record<CameraHint, string>> = {
  steady: 'steady — tripod or a still hold',
  slow: 'slow movement',
  fast: 'fast movement',
};

export function cameraWords(hint: CameraHint | null): string {
  return hint === null ? '—' : CAMERA_WORDS[hint];
}

/** Plain text for the clipboard (notes app, messages) to take on a shoot. */
export function shotListText(name: string, musicName: string | null, list: ShotList): string {
  const lines = [
    `Shot list — ${name}${musicName === null ? '' : ` (${musicName})`}`,
    `${String(list.shots.length)} shots · ${String(list.patternSeconds)} s` +
      (list.plays > 1 ? ` · repeats ${String(list.plays)}× to fill the song` : '') +
      (list.musicSeconds === null ? '' : ` · song ${list.musicSeconds.toFixed(0)} s`),
    `Film each shot for at least ${String(list.filmAtLeastSeconds)} s.`,
    '',
    ...list.shots.map(
      (shot) =>
        `${String(shot.number)}. ${shot.seconds.toFixed(2)} s` +
        (shot.beats === null ? '' : ` (${String(shot.beats)} beats)`) +
        ` · ${cameraWords(shot.camera)}` +
        (shot.note === '' ? '' : ` · ${shot.note}`),
    ),
  ];
  return lines.join('\n');
}
