import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { Clip } from '../../src/shared/model/timeline';
import { roughCut } from '../../src/shared/rough-cut';
import type { Transcript } from '../../src/shared/transcript';

const RATE = { num: 25, den: 1 };
const transcript: Transcript = {
  version: 1,
  language: 'en',
  model: 'test',
  words: [
    { text: 'Hello', from: 0, to: 400 },
    { text: 'welcome.', from: 400, to: 1000 },
    // 1.5 s pause
    { text: 'Um,', from: 2500, to: 2900 },
    { text: 'coffee.', from: 3000, to: 3500 },
    // silence to the end of the clip (5 s)
  ],
};
const clip: Clip = {
  id: '00000000-0000-4000-8000-000000000001',
  trackId: '00000000-0000-4000-8000-000000000002',
  mediaId: '00000000-0000-4000-8000-000000000003',
  start: toFrames(0),
  duration: toFrames(125),
  sourceIn: toFrames(0),
  linkId: null,
};

describe('transcript rough cut', () => {
  it('cuts long pauses (keeping a breath) and filler words, in sequence frames', () => {
    const cut = roughCut(transcript, clip, RATE, RATE, { pauses: true, fillers: true });
    expect(cut).toEqual({
      ranges: [
        { start: 29, end: 59 }, // 1.15–2.35 s: the pause less 0.15 s each side
        { start: 62, end: 73 }, // "Um,"
        { start: 91, end: 125 }, // trailing silence (no breath needed at the very end)
      ],
      pauses: 2,
      fillers: 1,
      frames: 75,
    });
  });

  it('does only what is asked, and follows the clip on the timeline and in its source', () => {
    expect(
      roughCut(transcript, clip, RATE, RATE, { pauses: false, fillers: true })?.ranges,
    ).toEqual([{ start: 62, end: 73 }]);
    // The same clip placed at frame 100 and starting 1 s into its source (25 frames).
    const later = {
      ...clip,
      start: toFrames(100),
      sourceIn: toFrames(25),
      duration: toFrames(100),
    };
    expect(
      roughCut(transcript, later, RATE, RATE, { pauses: false, fillers: true })?.ranges,
    ).toEqual([{ start: 137, end: 148 }]);
  });

  it('leaves clips at other speeds alone, and never removes a whole clip', () => {
    expect(
      roughCut(
        transcript,
        { ...clip, speed: { keys: [{ frame: toFrames(0), speed: 2 }], ease: 'linear' } },
        RATE,
        RATE,
        {
          pauses: true,
          fillers: true,
        },
      ),
    ).toBeNull();
    const silent: Transcript = { ...transcript, words: [] };
    expect(roughCut(silent, clip, RATE, RATE, { pauses: true, fillers: true })?.ranges).toEqual([]);
  });
});
