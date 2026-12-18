import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { Recipe } from '../../src/shared/model/recipe';
import type { Rhythm } from '../../src/shared/model/rhythm';
import { checkTimeline } from '../../src/shared/timeline/invariants';
import type { MediaFacts } from '../../src/shared/timeline/media-facts';
import {
  fitSlots,
  looseSlots,
  planSequence,
  WHOLE_SONG,
} from '../../src/shared/timeline/recipe-plan';

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
/** A fresh, predictable id generator for each plan. */
const ids = (): (() => string) => {
  let n = 0;
  return () => uuid(++n);
};
const SONG = uuid(900);
const facts: MediaFacts = {
  id: SONG,
  hasVideo: false,
  hasAudio: true,
  rate: { num: 48_000, den: 1 },
  length: toFrames(48_000 * 60),
  reference: false,
};
/** 120 BPM: a beat every 0.5 s, the first at 0.3 s. */
const rhythm: Rhythm = {
  version: 1,
  analysedAt: '2026-12-09T12:00:00.000Z',
  bpm: 120,
  beatsUs: Array.from({ length: 100 }, (_, i) => 300_000 + i * 500_000),
  confidence: 0.9,
};
const slot = (beats: number | null, seconds: number, note = '') => ({
  beats,
  seconds,
  transition: 'cut' as const,
  camera: null,
  note,
  colour: null,
});
const recipe = (slots: Recipe['slots']): Recipe => ({
  version: 1,
  name: 'Woods',
  width: 1080,
  height: 1920,
  shape: 'footage',
  sourceBpm: 120,
  match: 'close',
  slots,
});
const lookup = (id: string): MediaFacts | undefined => (id === SONG ? facts : undefined);
const music = { mediaId: SONG, fileName: 'song.wav', facts, rhythm };
const at30 = { num: 30, den: 1 };

describe('planSequence', () => {
  it('lays slots on the beat grid, starting the music on its first beat', () => {
    const plan = planSequence({
      recipe: recipe([slot(2, 1, 'wide'), slot(1, 0.5), slot(4, 2, 'drop')]),
      music,
      frameRate: at30,
      timing: WHOLE_SONG,
      size: { width: 1080, height: 1920 },
      createdAt: '2026-12-09T12:00:00.000Z',
      newId: ids(),
    });
    expect(plan.sequence).toMatchObject({ name: 'Woods — song.wav', width: 1080, height: 1920 });
    expect(plan.markers.map((m) => [m.start, m.duration, m.note])).toEqual([
      [0, 30, '1 · wide'],
      [30, 15, '2'],
      [45, 60, '3 · drop'],
    ]);
    // Music on A1 from its first beat (0.3 s = 14,400 samples) for the whole 105 frames.
    expect(plan.clips).toHaveLength(1);
    expect(plan.clips[0]).toMatchObject({
      start: 0,
      duration: 105,
      sourceIn: 14_400,
      linkId: null,
    });
    const a1 = plan.tracks.find((t) => t.kind === 'audio' && t.index === 0);
    expect(plan.clips[0]?.trackId).toBe(a1?.id);
    expect(checkTimeline(plan, lookup)).toEqual({ ok: true, value: undefined });
  });

  it('uses seconds when the music has no steady beat, or there is no music', () => {
    const noBeat = planSequence({
      recipe: recipe([slot(2, 1.2), slot(1, 0.4)]),
      music: { ...music, rhythm: { ...rhythm, bpm: null, beatsUs: [] } },
      frameRate: at30,
      timing: WHOLE_SONG,
      size: { width: 1080, height: 1920 },
      createdAt: '2026-12-09T12:00:00.000Z',
      newId: ids(),
    });
    expect(noBeat.markers.map((m) => [m.start, m.duration])).toEqual([
      [0, 36],
      [36, 12],
    ]);
    expect(noBeat.clips[0]).toMatchObject({ sourceIn: 0, duration: 48 });

    const silent = planSequence({
      recipe: recipe([slot(null, 1), slot(null, 2)]),
      music: null,
      frameRate: at30,
      timing: WHOLE_SONG,
      size: { width: 1080, height: 1920 },
      createdAt: '2026-12-09T12:00:00.000Z',
      newId: ids(),
    });
    expect(silent.clips).toEqual([]);
    expect(silent.sequence.name).toBe('Woods');
    expect(silent.markers.map((m) => [m.start, m.duration])).toEqual([
      [0, 30],
      [30, 60],
    ]);
  });

  it('half beats land between beats; the music is cut to what it has', () => {
    const short = { ...facts, length: toFrames(48_000) }; // 1 s of music
    const plan = planSequence({
      recipe: recipe([slot(0.5, 0.25), slot(1.5, 0.75)]),
      music: { ...music, facts: short },
      frameRate: at30,
      timing: WHOLE_SONG,
      size: { width: 1080, height: 1920 },
      createdAt: '2026-12-09T12:00:00.000Z',
      newId: ids(),
    });
    expect(plan.markers.map((m) => [m.start, m.duration])).toEqual([
      [0, 8],
      [8, 22],
    ]);
    // 1 s of music minus the 0.3 s before the first beat = 0.7 s = 21 frames.
    expect(plan.clips[0]?.duration).toBe(21);
  });

  it('loose: whole beats, cuts near a bar line snap onto it, the pattern repeats to the end', () => {
    // 2.5, 1.2 and 3 beats; 30 s of 120 BPM music = 60 beats after the first beat.
    const slots = looseSlots([slot(2.5, 1.25, 'a'), slot(1, 0.5, 'b'), slot(3, 1.5, 'c')], 120, 30);
    const lengths = slots.map((s) => s.beats ?? 0);
    expect(lengths.reduce((a, b) => a + b, 0)).toBe(60); // fills the song exactly
    expect(lengths.every((b) => Number.isInteger(b) && b >= 1)).toBe(true);
    // 2.5 → 3 beats, a beat from the bar at 4 → snaps to 4; then 1 (5, not near a later bar);
    // then 3 → ends at 8, a bar line.
    expect(lengths.slice(0, 3)).toEqual([4, 1, 3]);
    expect(slots.map((s) => s.note).slice(0, 4)).toEqual(['a', 'b', 'c', 'a']);
  });

  it('loose without a beat repeats in seconds; close keeps the pattern as it is', () => {
    const slots = looseSlots([slot(null, 1), slot(null, 2)], null, 5.5);
    expect(slots.map((s) => s.seconds)).toEqual([1, 2, 1, 1.5]);
    const close = planSequence({
      recipe: recipe([slot(2, 1), slot(1, 0.5)]),
      music,
      frameRate: at30,
      timing: WHOLE_SONG,
      size: { width: 1080, height: 1920 },
      createdAt: '2026-12-09T12:00:00.000Z',
      newId: ids(),
    });
    expect(close.markers).toHaveLength(2);
    const loose = planSequence({
      recipe: { ...recipe([slot(2, 1), slot(1, 0.5)]), match: 'loose' },
      music,
      frameRate: at30,
      timing: WHOLE_SONG,
      size: { width: 1080, height: 1920 },
      createdAt: '2026-12-09T12:00:00.000Z',
      newId: ids(),
    });
    // 60 s of music after the 0.3 s lead-in ≈ 119 beats, filled by repeating 2 + 1 (snapped to bars).
    expect(loose.markers.length).toBeGreaterThan(40);
    expect(loose.markers.at(-1)?.start).toBeGreaterThan(1700);
  });
});

describe('song start and length', () => {
  const plan = (timing: Partial<typeof WHOLE_SONG>, match: 'close' | 'loose' = 'loose') =>
    planSequence({
      recipe: { ...recipe([slot(2, 1), slot(1, 0.5)]), match },
      music,
      frameRate: at30,
      timing: { ...WHOLE_SONG, ...timing },
      size: { width: 1920, height: 1080 },
      createdAt: '2026-12-09T12:00:00.000Z',
      newId: ids(),
    });

  it('starts the music on the beat nearest the chosen time', () => {
    // Beats at 0.3, 0.8, … s: 10 s is nearest the beat at 9.8 s (= 470,400 samples).
    const made = plan({ startSeconds: 10 });
    expect(made.clips[0]).toMatchObject({ start: 0, sourceIn: 470_400 });
    expect(made.markers[0]?.start).toBe(0);
  });

  it('cuts the reel back to whole beats of the chosen length, and fades out', () => {
    // 17.2 s at 120 BPM → 34 whole beats = 17 s = 510 frames.
    const made = plan({ startSeconds: 10, lengthSeconds: 17.2, fadeOutSeconds: 2 });
    const end = Math.max(...made.markers.map((m) => m.start + m.duration));
    expect(end).toBe(510);
    expect(made.clips[0]).toMatchObject({ duration: 510 });
    expect(made.clips[0]?.audio?.fadeOut).toBe(60);
  });

  it('a close recipe stops when its slots run out, or earlier at the length', () => {
    expect(plan({ lengthSeconds: 60 }, 'close').markers).toHaveLength(2);
    const short = plan({ lengthSeconds: 1.2 }, 'close');
    expect(short.markers.map((m) => [m.start, m.duration])).toEqual([[0, 30]]);
  });

  it('uses the size it is given, whatever the recipe’s shape', () => {
    expect(plan({}).sequence).toMatchObject({ width: 1920, height: 1080 });
  });
});

describe('fitSlots', () => {
  it('trims the last slot to whole half beats, and drops what does not fit', () => {
    expect(fitSlots([slot(4, 2), slot(4, 2)], 120, 3.2).map((s) => s.beats)).toEqual([4, 2]);
    expect(fitSlots([slot(null, 2), slot(null, 2)], null, 3).map((s) => s.seconds)).toEqual([2, 1]);
  });
});
