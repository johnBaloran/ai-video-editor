import { describe, expect, it } from 'vitest';

import {
  cameraHint,
  recipeFromProfile,
  shotList,
  shotListText,
  RecipeSchema,
  slotSeconds,
  toHalfBeats,
} from '../../src/shared/model/recipe';
import type { StyleProfile } from '../../src/shared/model/style-profile';

const grey = { r: 0.5, g: 0.5, b: 0.5 };
const profile: StyleProfile = {
  version: 1,
  analysedAt: '2026-12-09T12:00:00.000Z',
  frameRate: { num: 30, den: 1 },
  durationFrames: 105,
  width: 2160,
  height: 3840,
  shots: [
    { start: 0, duration: 30, brightness: 0.4, saturation: 0.2, colour: grey },
    { start: 30, duration: 15, brightness: 0.5, saturation: 0.2, colour: grey },
    { start: 45, duration: 60, brightness: 0.6, saturation: 0.2, colour: grey },
  ],
  pacing: {
    shotCount: 3,
    meanSeconds: 1.167,
    medianSeconds: 1,
    minSeconds: 0.5,
    maxSeconds: 2,
    cutsPerMinute: 34.3,
  },
  audio: null,
};

describe('recipes', () => {
  it('makes one slot per shot, in half beats at the reference tempo', () => {
    const recipe = recipeFromProfile('Woods', profile, {
      version: 1,
      analysedAt: '2026-12-09T12:00:00.000Z',
      bpm: 120,
      beatsUs: [],
      confidence: 0.8,
    });
    expect(recipe.slots.map((slot) => [slot.beats, slot.seconds])).toEqual([
      [2, 1],
      [1, 0.5],
      [4, 2],
    ]);
    // Keeps the reference's 9:16 shape, scaled to at most 1920 on the long side.
    expect([recipe.width, recipe.height]).toEqual([1080, 1920]);
    expect(RecipeSchema.safeParse(recipe).success).toBe(true);
  });

  it('falls back to seconds when the reference has no beat', () => {
    const recipe = recipeFromProfile('Woods', profile, null);
    expect(recipe.sourceBpm).toBeNull();
    expect(recipe.slots.every((slot) => slot.beats === null)).toBe(true);
    const [first] = recipe.slots;
    expect(first === undefined ? 0 : slotSeconds(first, null)).toBe(1);
  });

  it('uses beats at the music tempo when both are known', () => {
    const slot = {
      beats: 2,
      seconds: 1,
      transition: 'cut' as const,
      note: '',
      camera: null,
      colour: null,
    };
    expect(slotSeconds(slot, 100)).toBeCloseTo(1.2);
    expect(toHalfBeats(0.1)).toBe(0.5);
    expect(toHalfBeats(1.74)).toBe(1.5);
    expect(toHalfBeats(1.76)).toBe(2);
  });

  it('rejects quarter beats and empty recipes', () => {
    const base = recipeFromProfile('Woods', profile, null);
    const quarter = { ...base, slots: [{ ...base.slots[0], beats: 0.25 }] };
    expect(RecipeSchema.safeParse(quarter).success).toBe(false);
    expect(RecipeSchema.safeParse({ ...base, slots: [] }).success).toBe(false);
  });
});

describe('shot list', () => {
  const recipe = recipeFromProfile(
    'Woods',
    {
      ...profile,
      shots: profile.shots.map((shot, index) => ({ ...shot, motion: [0, 0.05, 0.6][index] })),
    },
    null,
  );

  it('turns measured motion into camera hints (calibrated on real footage)', () => {
    expect(cameraHint(0)).toBe('steady');
    expect(cameraHint(0.05)).toBe('slow'); // a gimbal walk through a forest
    expect(cameraHint(0.48)).toBe('fast'); // a fast pan
    expect(cameraHint(undefined)).toBeNull(); // analysed before motion was measured
    expect(recipe.slots.map((slot) => slot.camera)).toEqual(['steady', 'slow', 'fast']);
  });

  it('lists each shot at the music tempo, with how long to film', () => {
    const tempo = {
      ...recipe,
      slots: recipe.slots.map((slot, i) => ({ ...slot, beats: [2, 1, 4][i] ?? 1 })),
    };
    const list = shotList(tempo, { bpm: 100, seconds: 30 });
    expect(list.shots.map((shot) => shot.seconds)).toEqual([1.2, 0.6, 2.4]);
    expect(list.patternSeconds).toBe(4.2);
    expect(list.plays).toBe(1); // close: the pattern plays once
    expect(list.filmAtLeastSeconds).toBe(4.8);
    const loose = shotList({ ...tempo, match: 'loose' }, { bpm: 100, seconds: 30 });
    expect(loose.plays).toBe(7.1);
    // Loose with reference seconds only: each shot is fitted to whole beats of the song.
    const fromSeconds = shotList({ ...recipe, match: 'loose' }, { bpm: 100, seconds: 30 });
    expect(fromSeconds.shots.map((shot) => [shot.beats, shot.seconds])).toEqual([
      [2, 1.2],
      [1, 0.6],
      [3, 1.8],
    ]);
  });

  it('copies as plain text for a shoot', () => {
    const text = shotListText('Woods', 'song.wav', shotList(recipe, null));
    expect(text).toContain('Shot list — Woods (song.wav)');
    expect(text).toContain('1. 1.00 s · steady — tripod or a still hold');
    expect(text).toContain('Film each shot for at least 4 s.');
  });
});
