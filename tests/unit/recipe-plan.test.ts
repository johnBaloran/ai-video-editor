import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { Recipe } from '../../src/shared/model/recipe';
import type { Rhythm } from '../../src/shared/model/rhythm';
import { checkTimeline } from '../../src/shared/timeline/invariants';
import type { MediaFacts } from '../../src/shared/timeline/media-facts';
import { planIdCount, planSequence } from '../../src/shared/timeline/recipe-plan';

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const ids = Array.from({ length: 50 }, (_, i) => uuid(i + 1));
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
  note,
  colour: null,
});
const recipe = (slots: Recipe['slots']): Recipe => ({
  version: 1,
  name: 'Woods',
  width: 1080,
  height: 1920,
  sourceBpm: 120,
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
      createdAt: '2026-12-09T12:00:00.000Z',
      ids,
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
      createdAt: '2026-12-09T12:00:00.000Z',
      ids,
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
      createdAt: '2026-12-09T12:00:00.000Z',
      ids,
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
      createdAt: '2026-12-09T12:00:00.000Z',
      ids,
    });
    expect(plan.markers.map((m) => [m.start, m.duration])).toEqual([
      [0, 8],
      [8, 22],
    ]);
    // 1 s of music minus the 0.3 s before the first beat = 0.7 s = 21 frames.
    expect(plan.clips[0]?.duration).toBe(21);
  });

  it('knows how many ids it needs', () => {
    expect(planIdCount(recipe([slot(1, 1), slot(1, 1), slot(1, 1)]))).toBe(9);
  });
});
