import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { Clip, SequenceTimeline, Track } from '../../src/shared/model/timeline';
import type { MediaFacts } from '../../src/shared/timeline/media-facts';
import {
  clipAt,
  clipsOnTrack,
  elapsedAtFrame,
  expectedSourceSeconds,
  frameAtElapsed,
  nextClipAfter,
  sourceSeconds,
  topVideoClip,
} from '../../src/renderer/src/features/program/schedule';

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const SEQ = uuid(1);
const NTSC = { num: 30000, den: 1001 };

function track(n: number, index: number, hidden = false): Track {
  return {
    id: uuid(n),
    sequenceId: SEQ,
    kind: 'video',
    index,
    name: `V${String(index + 1)}`,
    locked: false,
    hidden,
    muted: false,
  };
}

function clip(n: number, trackN: number, start: number, duration: number, sourceIn = 0): Clip {
  return {
    id: uuid(n),
    trackId: uuid(trackN),
    mediaId: uuid(50),
    start: toFrames(start),
    duration: toFrames(duration),
    sourceIn: toFrames(sourceIn),
    linkId: null,
  };
}

function sequence(tracks: Track[], clips: Clip[]): SequenceTimeline {
  return {
    sequence: {
      id: SEQ,
      name: 'S',
      frameRate: NTSC,
      width: 1920,
      height: 1080,
      sampleRate: 48_000,
      createdAt: '2026-12-09T12:00:00.000Z',
    },
    tracks,
    clips,
    markers: [],
    texts: [],
  };
}

const VIDEO_25: MediaFacts = {
  id: uuid(50),
  hasVideo: true,
  hasAudio: true,
  rate: { num: 25, den: 1 },
  length: toFrames(1000),
  reference: false,
};
const AUDIO_48K: MediaFacts = {
  id: uuid(50),
  hasVideo: false,
  hasAudio: true,
  rate: { num: 48_000, den: 1 },
  length: toFrames(4_800_000),
  reference: false,
};

describe('playback schedule', () => {
  const clips = [clip(10, 2, 30, 30), clip(11, 2, 0, 30), clip(12, 2, 90, 10)];

  it('finds the clip at a frame and the next one to pre-roll', () => {
    const sorted = clipsOnTrack(sequence([track(2, 0)], clips), uuid(2));
    expect(sorted.map((c) => c.start)).toEqual([0, 30, 90]);
    expect(clipAt(sorted, 29)?.id).toBe(uuid(11));
    expect(clipAt(sorted, 30)?.id).toBe(uuid(10));
    expect(clipAt(sorted, 60)).toBeUndefined(); // gap
    expect(nextClipAfter(sorted, 59)?.id).toBe(uuid(12));
    expect(nextClipAfter(sorted, 95)).toBeUndefined();
  });

  it('seeks to the centre of the source frame when paused, just past its start when pre-rolling', () => {
    const c = clip(10, 2, 30, 30, 50); // source frame 50 at 25 fps = 2 s
    // Sequence frame 30 (clip start) → source frame 50.
    expect(sourceSeconds(c, 30, NTSC, VIDEO_25, 'centre')).toBeCloseTo(2.02, 6);
    expect(sourceSeconds(c, 30, NTSC, VIDEO_25, 'start')).toBeCloseTo(2.0001, 6);
    // 30 sequence frames at 29.97 = 1.001 s = 25.025 source frames → floor 25 → source frame 75.
    expect(sourceSeconds(c, 60, NTSC, VIDEO_25, 'start')).toBeCloseTo(3.0001, 6);
    // Audio-only media: source units are samples.
    const a = clip(13, 2, 0, 30, 48_000);
    expect(sourceSeconds(a, 0, NTSC, AUDIO_48K, 'start')).toBeCloseTo(1.0001, 6);
  });

  it('knows where a playing clip should be for drift correction', () => {
    const c = clip(10, 2, 30, 30, 50);
    expect(expectedSourceSeconds(c, VIDEO_25, 0.5, NTSC)).toBeCloseTo(2.5, 9);
    expect(expectedSourceSeconds(c, VIDEO_25, -1, NTSC)).toBeCloseTo(2, 9);
  });

  it('follows the speed curve: 2× plays twice the source, a ramp follows its integral', () => {
    const fast = {
      ...clip(10, 2, 30, 30, 50),
      speed: { ease: 'linear' as const, keys: [{ frame: toFrames(0), speed: 2 }] },
    };
    expect(expectedSourceSeconds(fast, VIDEO_25, 0.5, NTSC)).toBeCloseTo(3, 9);
    // Ramping linearly from 1× to 3× over 30 frames (1 s at 30 fps): the average is 2×.
    const ramp = {
      ...clip(10, 2, 30, 30, 50),
      speed: {
        ease: 'linear' as const,
        keys: [
          { frame: toFrames(0), speed: 1 },
          { frame: toFrames(30), speed: 3 },
        ],
      },
    };
    expect(expectedSourceSeconds(ramp, VIDEO_25, 1, { num: 30, den: 1 })).toBeCloseTo(4, 9);
  });

  it('shows the top visible video track', () => {
    const tracks = [track(2, 0), track(3, 1)];
    const both = [clip(10, 2, 0, 100), clip(11, 3, 40, 20)];
    expect(topVideoClip(sequence(tracks, both), 10)?.id).toBe(uuid(10));
    expect(topVideoClip(sequence(tracks, both), 45)?.id).toBe(uuid(11));
    const hidden = [track(2, 0), track(3, 1, true)];
    expect(topVideoClip(sequence(hidden, both), 45)?.id).toBe(uuid(10));
    expect(topVideoClip(sequence(tracks, both), 200)).toBeUndefined();
  });

  it('runs the clock in exact frames at 29.97', () => {
    expect(frameAtElapsed(0, 1001, NTSC)).toBe(30);
    expect(frameAtElapsed(0, 1000.9, NTSC)).toBe(29);
    expect(frameAtElapsed(100, 0, NTSC)).toBe(100);
    expect(elapsedAtFrame(0, 30, NTSC)).toBeCloseTo(1001, 9);
  });
});
