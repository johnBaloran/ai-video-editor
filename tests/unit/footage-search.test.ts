import { describe, expect, it } from 'vitest';

import { searchQuery, shotNotes } from '../../src/shared/analysis/search';
import type { FootageAnalysis } from '../../src/shared/analysis/shots';

describe('footage search queries', () => {
  it('keeps meaningful words, each quoted as a word start, all required', () => {
    expect(searchQuery('Find me steady shots that pan right')).toBe(
      '"steady"* AND "pan"* AND "right"*',
    );
    expect(searchQuery('the of clips')).toBeNull();
    expect(searchQuery('')).toBeNull();
  });

  it('never lets typed text act as query syntax', () => {
    // Quotes, operators, columns and parentheses are just separators.
    expect(searchQuery('dark" OR text:* (NEAR) -shaky')).toBe(
      '"dark"* AND "text"* AND "near"* AND "shaky"*',
    );
    expect(searchQuery('café 4k')).toBe('"café"* AND "4k"*');
  });
});

describe('shot notes', () => {
  const analysis: FootageAnalysis = {
    version: 1,
    rate: { num: 30, den: 1 },
    frames: 120,
    shots: [
      {
        from: 0,
        to: 60,
        keyFrame: 30,
        brightness: 40,
        sharpness: 0.8,
        shake: 0.1,
        direction: 'left',
        speed: 0.4,
        motionPeak: 20,
      },
    ],
    wipes: [{ frame: 70, from: 68, to: 73 }],
  };
  it('describes shots in everyday words, plus covered lens and fastest moves', () => {
    const notes = shotNotes(analysis);
    expect(notes[0]).toMatchObject({ from: 0, to: 60 });
    for (const word of ['pans right', 'fast', 'steady', 'dark', 'night', 'sharp']) {
      expect(notes[0]?.text).toContain(word);
    }
    expect(notes.find((note) => note.text.includes('lens covered'))).toMatchObject({
      from: 68,
      to: 73,
    });
    expect(notes.find((note) => note.text.includes('fastest move'))).toMatchObject({
      from: 20,
      to: 21,
    });
  });
});
