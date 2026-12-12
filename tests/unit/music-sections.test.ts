import { describe, expect, it } from 'vitest';

import { energyEnvelope, musicSections } from '../../src/shared/music-sections';

/** A song shape: [seconds, dB] stretches, as 0.5 s energy steps. */
const song = (parts: readonly (readonly [number, number])[]): number[] =>
  parts.flatMap(([seconds, db]) => new Array<number>(seconds * 2).fill(db));

describe('music sections', () => {
  it('labels a song’s shape: intro, build, drop, break, drop, outro', () => {
    const energy = song([
      [10, -32],
      [10, -18],
      [20, -8],
      [8, -32],
      [15, -8],
      [8, -32],
    ]);
    const sections = musicSections(energy);
    expect(sections.map((s) => s.label)).toEqual([
      'intro',
      'build',
      'drop',
      'break',
      'drop',
      'outro',
    ]);
    // Boundaries within a second of the real ones (the energy is smoothed over a few seconds).
    const truth = [0, 10, 20, 40, 48, 63];
    sections.forEach((section, i) => {
      expect(Math.abs(section.from - (truth[i] ?? 0)), section.label).toBeLessThanOrEqual(1);
    });
    expect(sections.at(-1)?.to).toBe(71);
    expect(sections[2]?.energy).toBeGreaterThan(0.9);
  });

  it('snaps boundaries to nearby beats, and merges stretches too short to be sections', () => {
    const energy = song([
      [10, -32],
      [2, -8], // a 2 s blip: not a section
      [10, -32],
      [20, -8],
    ]);
    const beats = Array.from({ length: 100 }, (_, i) => i * 0.48 + 0.1);
    const sections = musicSections(energy, beats);
    expect(sections.map((s) => s.label)).toEqual(['intro', 'drop']);
    const boundary = sections[1]?.from ?? 0;
    expect(beats.some((beat) => Math.abs(beat - boundary) < 1e-9)).toBe(true);
    expect(musicSections([])).toEqual([]);
  });

  it('measures loudness every half second', () => {
    const rate = 1000;
    const samples = new Float32Array(rate * 2);
    samples.fill(0.5, 0, rate); // first second loud, then silence
    const db = energyEnvelope(samples, rate);
    expect(db).toHaveLength(4);
    expect(db[0]).toBeCloseTo(-6, 0);
    expect(db[3]).toBeLessThan(-80);
  });
});
