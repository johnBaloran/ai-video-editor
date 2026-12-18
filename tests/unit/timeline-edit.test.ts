import { DEFAULT_PERSON } from '../../src/shared/masks/person';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { toFrames } from '../../src/shared/brand';
import { NEUTRAL_COLOUR } from '../../src/shared/colour/grade';
import { NEUTRAL_AUDIO } from '../../src/shared/model/timeline';
import { TimelineCommandSchema } from '../../src/shared/commands/timeline-commands';
import type { Clip, SequenceTimeline, Track } from '../../src/shared/model/timeline';
import { applyTimelineCommand } from '../../src/shared/timeline/edit';
import { checkTimeline } from '../../src/shared/timeline/invariants';
import type { MediaFacts } from '../../src/shared/timeline/media-facts';
import { mediaFacts } from '../../src/shared/timeline/media-facts';
import { applyPatch, diffTimeline, isEmptyPatch } from '../../src/shared/timeline/patch';
import type { Rational } from '../../src/shared/time';

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
/** `count` fresh ids starting at `from` (well clear of the fixture ids below 100). */
const ids = (from: number, count = 20): string[] =>
  Array.from({ length: count }, (_, i) => uuid(from + i));

const SEQ = uuid(1);
const V1 = uuid(2);
const V2 = uuid(3);
const A1 = uuid(4);
const A2 = uuid(5);
const AV = uuid(10); // 10 s, 25 fps, picture + sound
const VID = uuid(11); // 4 s, 25 fps, picture only
const SND = uuid(12); // 10 s at 48 kHz, sound only

const MEDIA = new Map<string, MediaFacts>([
  [
    AV,
    {
      id: AV,
      hasVideo: true,
      hasAudio: true,
      rate: { num: 25, den: 1 },
      length: toFrames(250),
      reference: false,
    },
  ],
  [
    VID,
    {
      id: VID,
      hasVideo: true,
      hasAudio: false,
      rate: { num: 25, den: 1 },
      length: toFrames(100),
      reference: false,
    },
  ],
  [
    SND,
    {
      id: SND,
      hasVideo: false,
      hasAudio: true,
      rate: { num: 48_000, den: 1 },
      length: toFrames(480_000),
      reference: false,
    },
  ],
]);
const REF = uuid(13); // a reference reel: never allowed on a timeline
MEDIA.set(REF, {
  id: REF,
  hasVideo: true,
  hasAudio: true,
  rate: { num: 25, den: 1 },
  length: toFrames(250),
  reference: true,
});
const lookup = (id: string): MediaFacts | undefined => MEDIA.get(id);

function track(id: string, kind: 'video' | 'audio', index: number, name: string): Track {
  return { id, sequenceId: SEQ, kind, index, name, locked: false, hidden: false, muted: false };
}

function emptySequence(frameRate: Rational = { num: 25, den: 1 }): SequenceTimeline {
  return {
    sequence: {
      id: SEQ,
      name: 'Sequence 1',
      frameRate,
      width: 1920,
      height: 1080,
      sampleRate: 48_000,
      createdAt: '2026-12-09T12:00:00.000Z',
    },
    tracks: [
      track(V1, 'video', 0, 'V1'),
      track(V2, 'video', 1, 'V2'),
      track(A1, 'audio', 0, 'A1'),
      track(A2, 'audio', 1, 'A2'),
    ],
    clips: [],
    markers: [],
    texts: [],
  };
}

type CommandInput = z.input<typeof TimelineCommandSchema>;

function run(
  state: SequenceTimeline,
  input: CommandInput,
): ReturnType<typeof applyTimelineCommand> {
  return applyTimelineCommand(state, TimelineCommandSchema.parse(input), lookup);
}

function apply(state: SequenceTimeline, input: CommandInput): SequenceTimeline {
  const result = run(state, input);
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

function failure(state: SequenceTimeline, input: CommandInput): string {
  const result = run(state, input);
  return result.ok ? 'succeeded' : result.error.message;
}

/** [start, duration, sourceIn] of each clip on a track, in timeline order. */
function layout(state: SequenceTimeline, trackId: string): [number, number, number][] {
  return state.clips
    .filter((clip) => clip.trackId === trackId)
    .sort((a, b) => a.start - b.start)
    .map((clip) => [clip.start, clip.duration, clip.sourceIn]);
}

function clipAt(state: SequenceTimeline, trackId: string, start: number): Clip {
  const found = state.clips.find((clip) => clip.trackId === trackId && clip.start === start);
  if (found === undefined) {
    throw new Error(`No clip at ${String(start)}`);
  }
  return found;
}

function add(
  state: SequenceTimeline,
  at: number,
  mediaId: string,
  sourceIn: number,
  sourceOut: number,
  options: {
    mode?: 'insert' | 'overwrite';
    video?: string | null;
    audio?: string | null;
    idFrom?: number;
  } = {},
): SequenceTimeline {
  return apply(state, {
    type: 'timeline.addClips',
    sequenceId: SEQ,
    mode: options.mode ?? 'overwrite',
    at,
    items: [
      {
        mediaId,
        sourceIn,
        sourceOut,
        videoTrackId: options.video === undefined ? V1 : options.video,
        audioTrackId: options.audio === undefined ? A1 : options.audio,
      },
    ],
    newIds: ids(options.idFrom ?? 1000),
  });
}

describe('media facts', () => {
  it('uses the video frame rate, or the sample rate for sound-only media', () => {
    const video = {
      codec: 'h264',
      profile: null,
      width: 1920,
      height: 1080,
      rotation: 0 as const,
      frameRate: { num: 30000, den: 1001 },
      variableFrameRate: false,
      pixelFormat: null,
      bitDepth: 8,
      colorSpace: null,
      colorTransfer: null,
      colorPrimaries: null,
      colorRange: null,
      hdr: false,
    };
    const audio = { codec: 'aac', sampleRate: 48_000, channels: 2, channelLayout: null };
    const base = { container: 'mov', durationUs: 10_010_000, bitRate: null };
    expect(mediaFacts('m', { ...base, video, audio }, 'footage')).toMatchObject({
      rate: { num: 30000, den: 1001 },
      length: 300,
    });
    expect(mediaFacts('m', { ...base, video: null, audio }, 'footage')).toMatchObject({
      rate: { num: 48_000, den: 1 },
      length: 480_480,
    });
    expect(mediaFacts('m', { ...base, video: null, audio: null }, 'footage')).toBeUndefined();
  });
});

describe('timeline.addClips', () => {
  it('places picture and sound as a linked pair', () => {
    const state = add(emptySequence(), 10, AV, 25, 75);
    expect(layout(state, V1)).toEqual([[10, 50, 25]]);
    expect(layout(state, A1)).toEqual([[10, 50, 25]]);
    const [video, audio] = [clipAt(state, V1, 10), clipAt(state, A1, 10)];
    expect(video.linkId).not.toBeNull();
    expect(video.linkId).toBe(audio.linkId);
  });

  it('places only the streams the media has, unlinked', () => {
    const state = add(emptySequence(), 0, VID, 0, 50);
    expect(layout(state, V1)).toEqual([[0, 50, 0]]);
    expect(layout(state, A1)).toEqual([]);
    expect(clipAt(state, V1, 0).linkId).toBeNull();
  });

  it('converts source frames to sequence frames, rounding down', () => {
    // 25 frames of 25 fps media = 1 s = 29.97 frames at 29.97 → 29 whole frames.
    const state = add(emptySequence({ num: 30000, den: 1001 }), 0, VID, 0, 25);
    expect(layout(state, V1)).toEqual([[0, 29, 0]]);
  });

  it('places several items back to back', () => {
    const state = apply(emptySequence(), {
      type: 'timeline.addClips',
      sequenceId: SEQ,
      mode: 'overwrite',
      at: 0,
      items: [
        { mediaId: VID, sourceIn: 0, sourceOut: 10, videoTrackId: V1, audioTrackId: A1 },
        { mediaId: SND, sourceIn: 0, sourceOut: 48_000, videoTrackId: V1, audioTrackId: A1 },
        { mediaId: VID, sourceIn: 20, sourceOut: 30, videoTrackId: V1, audioTrackId: null },
      ],
      newIds: ids(1000),
    });
    expect(layout(state, V1)).toEqual([
      [0, 10, 0],
      [35, 10, 20],
    ]);
    expect(layout(state, A1)).toEqual([[10, 25, 0]]);
  });

  it('overwrite trims, splits and removes what is underneath', () => {
    let state = add(emptySequence(), 0, VID, 0, 100, { audio: null }); // V1 [0,100)
    state = add(state, 40, VID, 0, 20, { audio: null, idFrom: 2000 }); // overwrite [40,60)
    expect(layout(state, V1)).toEqual([
      [0, 40, 0],
      [40, 20, 0],
      [60, 40, 60],
    ]);
  });

  it('insert splits the clip under the playhead and pushes the rest along, keeping links in sync', () => {
    let state = add(emptySequence(), 0, AV, 0, 100); // V1 + A1 [0,100), linked
    state = add(state, 30, VID, 0, 10, { mode: 'insert', audio: null, idFrom: 2000 }); // into V1 only
    expect(layout(state, V1)).toEqual([
      [0, 30, 0],
      [30, 10, 0],
      [40, 70, 30],
    ]);
    // A1 was rippled too, because its clip is linked to the one that moved.
    expect(layout(state, A1)).toEqual([
      [0, 30, 0],
      [40, 70, 30],
    ]);
    const rightVideo = clipAt(state, V1, 40);
    const rightAudio = clipAt(state, A1, 40);
    expect(rightVideo.linkId).not.toBeNull();
    expect(rightVideo.linkId).toBe(rightAudio.linkId);
    expect(rightVideo.linkId).not.toBe(clipAt(state, V1, 0).linkId);
  });

  it('rejects bad source ranges and wrong tracks', () => {
    const state = emptySequence();
    expect(
      failure(state, {
        type: 'timeline.addClips',
        sequenceId: SEQ,
        mode: 'overwrite',
        at: 0,
        items: [
          { mediaId: VID, sourceIn: 10, sourceOut: 10, videoTrackId: V1, audioTrackId: null },
        ],
        newIds: ids(1000),
      }),
    ).toMatch(/at least one frame/);
    expect(
      failure(state, {
        type: 'timeline.addClips',
        sequenceId: SEQ,
        mode: 'overwrite',
        at: 0,
        items: [
          { mediaId: VID, sourceIn: 0, sourceOut: 101, videoTrackId: V1, audioTrackId: null },
        ],
        newIds: ids(1000),
      }),
    ).toMatch(/past the end/);
    expect(
      failure(state, {
        type: 'timeline.addClips',
        sequenceId: SEQ,
        mode: 'overwrite',
        at: 0,
        items: [{ mediaId: VID, sourceIn: 0, sourceOut: 10, videoTrackId: A1, audioTrackId: null }],
        newIds: ids(1000),
      }),
    ).toMatch(/not a video track/);
    expect(
      failure(state, {
        type: 'timeline.addClips',
        sequenceId: SEQ,
        mode: 'overwrite',
        at: 0,
        items: [
          { mediaId: SND, sourceIn: 0, sourceOut: 48_000, videoTrackId: V1, audioTrackId: null },
        ],
        newIds: ids(1000),
      }),
    ).toMatch(/Nothing to place/);
    expect(
      failure(state, {
        type: 'timeline.addClips',
        sequenceId: SEQ,
        mode: 'overwrite',
        at: 0,
        items: [
          { mediaId: uuid(99), sourceIn: 0, sourceOut: 10, videoTrackId: V1, audioTrackId: null },
        ],
        newIds: ids(1000),
      }),
    ).toMatch(/no longer in the project/);
  });

  it('needs enough fresh ids, and never reuses one', () => {
    const state = emptySequence();
    const input = (newIds: string[]): CommandInput => ({
      type: 'timeline.addClips',
      sequenceId: SEQ,
      mode: 'overwrite',
      at: 0,
      items: [{ mediaId: AV, sourceIn: 0, sourceOut: 10, videoTrackId: V1, audioTrackId: A1 }],
      newIds,
    });
    expect(failure(state, input(ids(1000, 2)))).toMatch(/ran out of new ids/);
    expect(failure(state, input([V1, ...ids(1000)]))).toMatch(/reused an id/);
  });
});

describe('timeline.place (filling slots)', () => {
  it('overwrites exactly the range, picture only, unlinked', () => {
    let state = add(emptySequence(), 0, AV, 0, 100); // linked V1/A1 [0,100)
    state = apply(state, {
      type: 'timeline.place',
      sequenceId: SEQ,
      placements: [{ mediaId: VID, trackId: V1, at: 30, duration: 20, sourceIn: 10 }],
      newIds: ids(3000),
    });
    expect(layout(state, V1)).toEqual([
      [0, 30, 0],
      [30, 20, 10],
      [50, 50, 50],
    ]);
    expect(layout(state, A1)).toEqual([[0, 100, 0]]); // the sound underneath is untouched
    expect(clipAt(state, V1, 30).linkId).toBeNull();
  });

  it('refuses sound-only media on a video track, and references', () => {
    const base = emptySequence();
    expect(
      failure(base, {
        type: 'timeline.place',
        sequenceId: SEQ,
        placements: [{ mediaId: SND, trackId: V1, at: 0, duration: 10, sourceIn: 0 }],
        newIds: ids(3000),
      }),
    ).toMatch(/no video for V1/);
    expect(
      failure(base, {
        type: 'timeline.place',
        sequenceId: SEQ,
        placements: [{ mediaId: REF, trackId: V1, at: 0, duration: 10, sourceIn: 0 }],
        newIds: ids(3000),
      }),
    ).toMatch(/References can't/);
    expect(
      failure(base, {
        type: 'timeline.place',
        sequenceId: SEQ,
        placements: [{ mediaId: VID, trackId: V1, at: 0, duration: 10, sourceIn: 95 }],
        newIds: ids(3000),
      }),
    ).toMatch(/past the end/);
  });
});

describe('clip.transform', () => {
  it('sets and resets picture placement, kept through split and move', () => {
    let state = add(emptySequence(), 0, VID, 0, 100, { audio: null });
    const clip = clipAt(state, V1, 0);
    state = apply(state, {
      type: 'clip.transform',
      sequenceId: SEQ,
      clipIds: [clip.id],
      transform: { scale: 2, x: 0.1, y: -0.2 },
    });
    expect(clipAt(state, V1, 0).transform).toEqual({ scale: 2, x: 0.1, y: -0.2 });
    state = apply(state, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 40,
      clipIds: [clip.id],
      newIds: ids(4000),
    });
    expect(clipAt(state, V1, 40).transform).toEqual({ scale: 2, x: 0.1, y: -0.2 });
    // Reset: back to no transform at all (fitted and centred), not an identity value.
    state = apply(state, {
      type: 'clip.transform',
      sequenceId: SEQ,
      clipIds: [clip.id],
      transform: null,
    });
    expect('transform' in clipAt(state, V1, 0)).toBe(false);
  });

  it('undoes exactly', () => {
    const before = add(emptySequence(), 0, VID, 0, 100, { audio: null });
    const after = apply(before, {
      type: 'clip.transform',
      sequenceId: SEQ,
      clipIds: [clipAt(before, V1, 0).id],
      transform: { scale: 3.16, x: 0, y: 0 },
    });
    expect(applyPatch(after, diffTimeline(after, before))).toEqual(before);
  });

  it('refuses out-of-range values and unknown clips', () => {
    const state = add(emptySequence(), 0, VID, 0, 100, { audio: null });
    expect(() =>
      TimelineCommandSchema.parse({
        type: 'clip.transform',
        sequenceId: SEQ,
        clipIds: [clipAt(state, V1, 0).id],
        transform: { scale: 0, x: 0, y: 0 },
      }),
    ).toThrow();
    expect(
      failure(state, {
        type: 'clip.transform',
        sequenceId: SEQ,
        clipIds: [uuid(999)],
        transform: { scale: 2, x: 0, y: 0 },
      }),
    ).not.toBe('succeeded');
  });
});

describe('clip.colour', () => {
  it('grades and resets, independently of the framing', () => {
    let state = add(emptySequence(), 0, VID, 0, 100, { audio: null });
    const id = clipAt(state, V1, 0).id;
    const warm = { ...NEUTRAL_COLOUR, temperature: 40, exposure: 0.5 };
    state = apply(state, { type: 'clip.colour', sequenceId: SEQ, clipIds: [id], colour: warm });
    state = apply(state, {
      type: 'clip.transform',
      sequenceId: SEQ,
      clipIds: [id],
      transform: { scale: 2, x: 0, y: 0 },
    });
    // Fit keeps the grade; resetting the grade keeps the framing.
    state = apply(state, {
      type: 'clip.transform',
      sequenceId: SEQ,
      clipIds: [id],
      transform: null,
    });
    expect(clipAt(state, V1, 0).colour).toEqual(warm);
    state = apply(state, {
      type: 'clip.transform',
      sequenceId: SEQ,
      clipIds: [id],
      transform: { scale: 2, x: 0, y: 0 },
    });
    state = apply(state, { type: 'clip.colour', sequenceId: SEQ, clipIds: [id], colour: null });
    expect('colour' in clipAt(state, V1, 0)).toBe(false);
    expect(clipAt(state, V1, 0).transform).toEqual({ scale: 2, x: 0, y: 0 });
    // A neutral grade is stored as no grade at all.
    state = apply(state, {
      type: 'clip.colour',
      sequenceId: SEQ,
      clipIds: [id],
      colour: NEUTRAL_COLOUR,
    });
    expect('colour' in clipAt(state, V1, 0)).toBe(false);
  });
});

describe('clip.opacity', () => {
  it('sets and resets opacity, keeping framing and grade', () => {
    let state = add(emptySequence(), 0, VID, 0, 100, { audio: null });
    const id = clipAt(state, V1, 0).id;
    const warm = { ...NEUTRAL_COLOUR, temperature: 20 };
    state = apply(state, { type: 'clip.colour', sequenceId: SEQ, clipIds: [id], colour: warm });
    state = apply(state, { type: 'clip.opacity', sequenceId: SEQ, clipIds: [id], opacity: 0.4 });
    expect(clipAt(state, V1, 0).opacity).toBe(0.4);
    expect(clipAt(state, V1, 0).colour).toEqual(warm);
    // Fully opaque is stored as no opacity at all.
    state = apply(state, { type: 'clip.opacity', sequenceId: SEQ, clipIds: [id], opacity: 1 });
    expect('opacity' in clipAt(state, V1, 0)).toBe(false);
    expect(() =>
      TimelineCommandSchema.parse({
        type: 'clip.opacity',
        sequenceId: SEQ,
        clipIds: [id],
        opacity: 2,
      }),
    ).toThrow();
  });
});

describe('clip.transition', () => {
  /** Two picture-only clips butted at frame 40: A plays source 0–40, B plays source 50–90. */
  function cut(): { state: SequenceTimeline; a: string; b: string } {
    let state = add(emptySequence(), 0, VID, 0, 40, { audio: null });
    state = add(state, 40, VID, 50, 90, { audio: null, idFrom: 2000 });
    return { state, a: clipAt(state, V1, 0).id, b: clipAt(state, V1, 40).id };
  }
  const set = (
    clipId: string,
    transition: { kind: 'dissolve' | 'crossfade' | 'flash'; duration: number } | null,
  ): CommandInput => ({
    type: 'clip.transition',
    sequenceId: SEQ,
    items: [{ clipId, transition }],
  });

  it('puts a dissolve on the cut, centred, and undoes exactly', () => {
    const { state, b } = cut();
    const after = apply(state, set(b, { kind: 'dissolve', duration: 10 }));
    expect(clipAt(after, V1, 40).transition).toEqual({ kind: 'dissolve', duration: 10 });
    const undone = applyPatch(after, diffTimeline(after, state));
    expect(isEmptyPatch(diffTimeline(undone, state))).toBe(true);
  });

  it('refuses transitions that cannot play', () => {
    const { state, a, b } = cut();
    // The first clip has nothing before it.
    expect(failure(state, set(a, { kind: 'dissolve', duration: 10 }))).toMatch(
      /needs a clip right before/,
    );
    // Sound-only kinds on picture, and longer than the clips either side.
    expect(failure(state, set(b, { kind: 'crossfade', duration: 10 }))).toMatch(/for sound clips/);
    expect(failure(state, set(b, { kind: 'dissolve', duration: 100 }))).not.toBe('succeeded');
    // No footage before B's in point (it starts at source 0).
    let tight = add(emptySequence(), 0, VID, 0, 40, { audio: null });
    tight = add(tight, 40, VID, 0, 40, { audio: null, idFrom: 2000 });
    expect(
      failure(tight, set(clipAt(tight, V1, 40).id, { kind: 'dissolve', duration: 10 })),
    ).toMatch(/enough footage before/);
  });

  it('is dropped when an edit breaks it, and a split keeps it on the left half only', () => {
    const { state, b } = cut();
    const faded = apply(state, set(b, { kind: 'flash', duration: 6 }));
    // Split B: the left half keeps the transition from A; the right half starts with a cut.
    const split = apply(faded, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 60,
      clipIds: [b],
      newIds: ids(4000),
    });
    expect(clipAt(split, V1, 40).transition).toEqual({ kind: 'flash', duration: 6 });
    expect(clipAt(split, V1, 60).transition).toBeUndefined();
    // Move B away from A: there's no cut any more, so the flash goes.
    const moved = apply(faded, {
      type: 'timeline.move',
      sequenceId: SEQ,
      clipIds: [b],
      delta: 30,
      trackOffset: { video: 0, audio: 0 },
      newIds: ids(5000),
    });
    expect(clipAt(moved, V1, 70).transition).toBeUndefined();
    // Restoring a broken transition directly is refused by the timeline checks.
    expect(
      failure(moved, {
        type: 'timeline.restore',
        sequenceId: SEQ,
        patch: {
          tracks: { upsert: [], remove: [] },
          clips: {
            upsert: [{ ...clipAt(moved, V1, 70), transition: { kind: 'flash', duration: 6 } }],
            remove: [],
          },
          markers: { upsert: [], remove: [] },
        },
      }),
    ).toMatch(/needs a clip right before/);
  });
});

describe('clip.speed', () => {
  it('a constant speed keeps the footage and changes the length; splits keep their place', () => {
    let state = add(emptySequence(), 0, VID, 0, 80, { audio: null });
    const id = clipAt(state, V1, 0).id;
    state = apply(state, {
      type: 'clip.speed',
      sequenceId: SEQ,
      clipIds: [id],
      speed: { ease: 'linear', keys: [{ frame: 0, speed: 2 }] },
      keepSource: true,
    });
    expect(layout(state, V1)).toEqual([[0, 40, 0]]);
    // Split at 10: the right half starts 20 source frames in (2× speed).
    state = apply(state, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 10,
      clipIds: [id],
      newIds: ids(6000),
    });
    expect(layout(state, V1)).toEqual([
      [0, 10, 0],
      [10, 30, 20],
    ]);
    expect(clipAt(state, V1, 10).speed?.keys).toEqual([{ frame: 0, speed: 2 }]);
    // Back to normal: the same footage at 1× is twice as long again.
    state = apply(state, {
      type: 'clip.speed',
      sequenceId: SEQ,
      clipIds: [clipAt(state, V1, 10).id],
      speed: null,
      keepSource: true,
    });
    expect(layout(state, V1)).toEqual([
      [0, 10, 0],
      [10, 60, 20],
    ]);
    expect('speed' in clipAt(state, V1, 10)).toBe(false);
  });

  it('a ramp keeps the length, and is refused if it would play past the end of the media', () => {
    const state = add(emptySequence(), 0, VID, 0, 40, { audio: null });
    const id = clipAt(state, V1, 0).id;
    const ramped = apply(state, {
      type: 'clip.speed',
      sequenceId: SEQ,
      clipIds: [id],
      speed: {
        ease: 'smooth',
        keys: [
          { frame: 0, speed: 1 },
          { frame: 40, speed: 2 },
        ],
      },
      keepSource: false,
    });
    expect(layout(ramped, V1)).toEqual([[0, 40, 0]]);
    expect(
      failure(state, {
        type: 'clip.speed',
        sequenceId: SEQ,
        clipIds: [id],
        speed: { ease: 'linear', keys: [{ frame: 0, speed: 4 }] },
        keepSource: false,
      }),
    ).toMatch(/past the end of its media/);
  });
});

describe('clip.effects', () => {
  it('sets effects in time order, splits them between halves, and refuses ones past the end', () => {
    let state = add(emptySequence(), 0, VID, 0, 60, { audio: null });
    const id = clipAt(state, V1, 0).id;
    state = apply(state, {
      type: 'clip.effects',
      sequenceId: SEQ,
      clipId: id,
      effects: [
        { kind: 'zoomPunch', at: 40, duration: 10, amount: 0.6 },
        { kind: 'flash', at: 0, duration: 8, amount: 0.9 },
      ],
    });
    expect(clipAt(state, V1, 0).effects?.map((effect) => effect.at)).toEqual([0, 40]);
    const split = apply(state, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 30,
      clipIds: [id],
      newIds: ids(7000),
    });
    expect(clipAt(split, V1, 0).effects?.map((effect) => effect.kind)).toEqual(['flash']);
    expect(clipAt(split, V1, 30).effects).toEqual([
      { kind: 'zoomPunch', at: 10, duration: 10, amount: 0.6 },
    ]);
    expect(
      failure(state, {
        type: 'clip.effects',
        sequenceId: SEQ,
        clipId: id,
        effects: [{ kind: 'shake', at: 60, duration: 5, amount: 1 }],
      }),
    ).toMatch(/inside the clip/);
  });
});

describe('clip.audio', () => {
  it('sets a sound clip’s mix, refuses it on pictures, and splits fades between halves', () => {
    let state = add(emptySequence(), 0, AV, 0, 100);
    const sound = clipAt(state, A1, 0).id;
    const picture = clipAt(state, V1, 0).id;
    const audio = { ...NEUTRAL_AUDIO, gainDb: -6, fadeIn: 10, fadeOut: 10 };
    state = apply(state, { type: 'clip.audio', sequenceId: SEQ, clipIds: [sound], audio });
    expect(clipAt(state, A1, 0).audio?.gainDb).toBe(-6);
    expect(
      failure(state, { type: 'clip.audio', sequenceId: SEQ, clipIds: [picture], audio }),
    ).toMatch(/audio tracks/);
    const split = apply(state, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 50,
      clipIds: [sound],
      newIds: ids(8000),
    });
    expect([clipAt(split, A1, 0).audio?.fadeIn, clipAt(split, A1, 0).audio?.fadeOut]).toEqual([
      10, 0,
    ]);
    expect([clipAt(split, A1, 50).audio?.fadeIn, clipAt(split, A1, 50).audio?.fadeOut]).toEqual([
      0, 10,
    ]);
    // Back to as recorded: no mix stored.
    const reset = apply(state, {
      type: 'clip.audio',
      sequenceId: SEQ,
      clipIds: [sound],
      audio: null,
    });
    expect('audio' in clipAt(reset, A1, 0)).toBe(false);
  });
});

describe('clip.person', () => {
  it('sets a picture’s person mask use, refuses it on sound, keeps it on both halves of a split', () => {
    let state = add(emptySequence(), 0, AV, 0, 100);
    const sound = clipAt(state, A1, 0).id;
    const picture = clipAt(state, V1, 0).id;
    const person = { ...DEFAULT_PERSON, front: true, grow: -2 };
    state = apply(state, { type: 'clip.person', sequenceId: SEQ, clipIds: [picture], person });
    expect(clipAt(state, V1, 0).person).toEqual(person);
    expect(
      failure(state, { type: 'clip.person', sequenceId: SEQ, clipIds: [sound], person }),
    ).toMatch(/video tracks/);
    const split = apply(state, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 50,
      clipIds: [picture],
      newIds: ids(8100),
    });
    expect(clipAt(split, V1, 50).person).toEqual(person);
    // Doing nothing with the mask stores nothing.
    const off = apply(state, {
      type: 'clip.person',
      sequenceId: SEQ,
      clipIds: [picture],
      person: { ...person, front: false },
    });
    expect('person' in clipAt(off, V1, 0)).toBe(false);
  });
});

describe('timeline.cutRanges', () => {
  it('removes ranges from a clip and its sound, closing each gap and pulling later clips in', () => {
    let state = add(emptySequence(), 0, AV, 0, 100);
    state = add(state, 100, AV, 0, 30, { idFrom: 3000 });
    const picture = clipAt(state, V1, 0).id;
    state = apply(state, {
      type: 'timeline.cutRanges',
      sequenceId: SEQ,
      clipId: picture,
      ranges: [
        { start: toFrames(50), end: toFrames(60) },
        { start: toFrames(10), end: toFrames(20) },
      ],
      newIds: ids(9000, 16),
    });
    const on = (track: string): [number, number, number][] =>
      state.clips
        .filter((clip) => clip.trackId === track)
        .sort((a, b) => a.start - b.start)
        .map((clip) => [clip.start, clip.duration, clip.sourceIn]);
    // Kept: source 0–10, 20–50, 60–100, butted together; the next clip moves 20 frames earlier.
    expect(on(V1)).toEqual([
      [0, 10, 0],
      [10, 30, 20],
      [40, 40, 60],
      [80, 30, 0],
    ]);
    expect(on(A1).map(([start, duration]) => [start, duration])).toEqual([
      [0, 10],
      [10, 30],
      [40, 40],
      [80, 30],
    ]);
    // Each piece of picture stays linked to its piece of sound.
    const links = state.clips.filter((clip) => clip.trackId === V1).map((clip) => clip.linkId);
    expect(new Set(links).size).toBe(4);
  });

  it('refuses ranges outside the clip, overlapping ranges, or removing everything', () => {
    const state = add(emptySequence(), 0, VID, 0, 100, { audio: null });
    const clipId = clipAt(state, V1, 0).id;
    const cut = (ranges: { start: number; end: number }[]): string =>
      failure(state, {
        type: 'timeline.cutRanges',
        sequenceId: SEQ,
        clipId,
        ranges: ranges.map((range) => ({ start: toFrames(range.start), end: toFrames(range.end) })),
        newIds: ids(9100, 8),
      });
    expect(cut([{ start: 90, end: 110 }])).toMatch(/inside the clip/);
    expect(
      cut([
        { start: 10, end: 30 },
        { start: 20, end: 40 },
      ]),
    ).toMatch(/not overlap/);
    expect(cut([{ start: 0, end: 100 }])).toMatch(/whole clip/);
  });
});

describe('roll and slip', () => {
  /** A [0,40) plays source 0–40; B [40,80) plays source 50–90 (VID is 100 frames). */
  function butted(): SequenceTimeline {
    const state = add(emptySequence(), 0, VID, 0, 40, { audio: null });
    return add(state, 40, VID, 50, 90, { audio: null, idFrom: 2000 });
  }
  const roll = (clipId: string, edge: 'start' | 'end', delta: number): CommandInput => ({
    type: 'timeline.roll',
    sequenceId: SEQ,
    clipId,
    edge,
    delta,
  });

  it('rolls the cut either way; the total length is unchanged', () => {
    const state = butted();
    const a = clipAt(state, V1, 0).id;
    expect(layout(apply(state, roll(a, 'end', 10)), V1)).toEqual([
      [0, 50, 0],
      [50, 30, 60],
    ]);
    // From the other clip's start edge, the same cut.
    const b = clipAt(state, V1, 40).id;
    expect(layout(apply(state, roll(b, 'start', -10)), V1)).toEqual([
      [0, 30, 0],
      [30, 50, 40],
    ]);
  });

  it('refuses a roll past the footage, or where nothing is butted', () => {
    const state = butted();
    const a = clipAt(state, V1, 0).id;
    // B can't start before its source 0: at most 50 frames earlier — and A would vanish first.
    expect(failure(state, roll(a, 'end', -45))).not.toBe('succeeded');
    expect(failure(state, roll(a, 'start', 5))).toMatch(/butted together/);
  });

  it('rolls linked picture and sound together', () => {
    let state = add(emptySequence(), 0, AV, 0, 100);
    state = apply(state, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 50,
      clipIds: [clipAt(state, V1, 0).id],
      newIds: ids(3000),
    });
    const rolled = apply(state, roll(clipAt(state, V1, 0).id, 'end', 5));
    expect(clipAt(rolled, V1, 55).start).toBe(55);
    expect(clipAt(rolled, A1, 55).start).toBe(55);
  });

  it('slips the footage but not the clip, linked sound included', () => {
    const state = add(emptySequence(), 0, AV, 30, 90);
    const slipped = apply(state, {
      type: 'timeline.slip',
      sequenceId: SEQ,
      clipId: clipAt(state, V1, 0).id,
      delta: 10,
    });
    expect(layout(slipped, V1)).toEqual([[0, 60, 40]]);
    // Same media, same source units: the sound slips by the same 10 frames.
    expect(clipAt(slipped, A1, 0).sourceIn).toBe(clipAt(state, A1, 0).sourceIn + 10);
    expect(
      failure(state, {
        type: 'timeline.slip',
        sequenceId: SEQ,
        clipId: clipAt(state, V1, 0).id,
        delta: -40,
      }),
    ).toMatch(/no more footage before/);
    expect(
      failure(state, {
        type: 'timeline.slip',
        sequenceId: SEQ,
        clipId: clipAt(state, V1, 0).id,
        delta: 200,
      }),
    ).toMatch(/past the end of its media/);
  });
});

describe('text', () => {
  const style = {
    font: 'Helvetica Neue',
    size: 0.08,
    weight: 700 as const,
    italic: false,
    colour: '#ffffff',
    outline: 0,
    outlineColour: '#000000',
    box: '#000000',
    boxOpacity: 0,
    shadow: true,
    align: 'center' as const,
    x: 0.5,
    y: 0.8,
    maxWidth: 0.8,
    uppercase: false,
  };
  const text = (id: number, start: number, duration: number, trackId = V2) => ({
    id: uuid(id),
    sequenceId: SEQ,
    trackId,
    start,
    duration,
    content: 'Hello',
    style,
    animation: { in: 'fade' as const, out: 'none' as const, frames: 8 },
    corners: null,
  });

  it('adds, edits and removes text, and undoes exactly', () => {
    const state = emptySequence();
    const added = apply(state, { type: 'text.add', sequenceId: SEQ, items: [text(9000, 10, 30)] });
    expect(added.texts.map((t) => t.content)).toEqual(['Hello']);
    const edited = apply(added, {
      type: 'text.update',
      sequenceId: SEQ,
      item: { ...text(9000, 10, 30), content: 'Golden hour' },
    });
    expect(edited.texts[0]?.content).toBe('Golden hour');
    expect(isEmptyPatch(diffTimeline(applyPatch(edited, diffTimeline(edited, added)), added))).toBe(
      true,
    );
    const removed = apply(edited, { type: 'text.remove', sequenceId: SEQ, textIds: [uuid(9000)] });
    expect(removed.texts).toEqual([]);
  });

  it('refuses overlapping text on a track, and text on a sound track', () => {
    const state = apply(emptySequence(), {
      type: 'text.add',
      sequenceId: SEQ,
      items: [text(9000, 10, 30)],
    });
    expect(
      failure(state, { type: 'text.add', sequenceId: SEQ, items: [text(9001, 30, 10)] }),
    ).toMatch(/overlaps other text/);
    // On another track it's fine.
    expect(
      failure(state, { type: 'text.add', sequenceId: SEQ, items: [text(9001, 30, 10, V1)] }),
    ).toBe('succeeded');
    expect(
      failure(state, { type: 'text.add', sequenceId: SEQ, items: [text(9002, 50, 10, A1)] }),
    ).toMatch(/video track/);
  });

  it('goes with its track when the track is removed', () => {
    const state = apply(emptySequence(), {
      type: 'text.add',
      sequenceId: SEQ,
      items: [text(9000, 10, 30)],
    });
    const removed = apply(state, { type: 'track.remove', sequenceId: SEQ, trackId: V2 });
    expect(removed.texts).toEqual([]);
  });
});

describe('references', () => {
  it('can never be placed on a timeline, by an edit or by a restored patch', () => {
    expect(
      failure(emptySequence(), {
        type: 'timeline.addClips',
        sequenceId: SEQ,
        mode: 'overwrite',
        at: 0,
        items: [{ mediaId: REF, sourceIn: 0, sourceOut: 25, videoTrackId: V1, audioTrackId: A1 }],
        newIds: ids(1000),
      }),
    ).toMatch(/References can't be placed/);
    const sneaky: Clip = {
      id: uuid(900),
      trackId: V1,
      mediaId: REF,
      start: toFrames(0),
      duration: toFrames(10),
      sourceIn: toFrames(0),
      linkId: null,
    };
    expect(
      failure(emptySequence(), {
        type: 'timeline.restore',
        sequenceId: SEQ,
        patch: {
          tracks: { upsert: [], remove: [] },
          clips: { upsert: [sneaky], remove: [] },
          markers: { upsert: [], remove: [] },
        },
      }),
    ).toMatch(/uses a reference/);
  });
});

describe('timeline.move', () => {
  it('moves a clip with its linked partner and overwrites at the destination', () => {
    let state = add(emptySequence(), 0, AV, 0, 50); // linked V1/A1 [0,50)
    state = add(state, 100, VID, 0, 100, { audio: null, idFrom: 2000 }); // V1 [100,200)
    const moving = clipAt(state, V1, 0);
    state = apply(state, {
      type: 'timeline.move',
      sequenceId: SEQ,
      clipIds: [moving.id],
      delta: 120,
      trackOffset: { video: 0, audio: 1 },
      newIds: ids(3000),
    });
    expect(layout(state, V1)).toEqual([
      [100, 20, 0],
      [120, 50, 0],
      [170, 30, 70],
    ]);
    expect(layout(state, A1)).toEqual([]);
    expect(layout(state, A2)).toEqual([[120, 50, 0]]);
  });

  it('refuses moves off the timeline or onto missing tracks', () => {
    const state = add(emptySequence(), 10, AV, 0, 50);
    const id = clipAt(state, V1, 10).id;
    expect(
      failure(state, {
        type: 'timeline.move',
        sequenceId: SEQ,
        clipIds: [id],
        delta: -11,
        trackOffset: { video: 0, audio: 0 },
        newIds: [],
      }),
    ).toMatch(/before the start/);
    expect(
      failure(state, {
        type: 'timeline.move',
        sequenceId: SEQ,
        clipIds: [id],
        delta: 0,
        trackOffset: { video: 2, audio: 0 },
        newIds: [],
      }),
    ).toMatch(/no video track/);
    expect(
      failure(state, {
        type: 'timeline.move',
        sequenceId: SEQ,
        clipIds: [uuid(98)],
        delta: 1,
        trackOffset: { video: 0, audio: 0 },
        newIds: [],
      }),
    ).toMatch(/no longer in the sequence/);
  });
});

describe('timeline.trim', () => {
  const twoClips = (): SequenceTimeline => {
    const first = add(emptySequence(), 0, AV, 50, 100); // linked [0,50) source 50
    return add(first, 60, VID, 0, 40, { audio: null, idFrom: 2000 }); // V1 [60,100)
  };

  it('trims the end of a clip and its linked partner', () => {
    const state = apply(twoClips(), {
      type: 'timeline.trim',
      sequenceId: SEQ,
      clipId: clipAt(twoClips(), V1, 0).id,
      edge: 'end',
      delta: -20,
      ripple: false,
    });
    expect(layout(state, V1)).toEqual([
      [0, 30, 50],
      [60, 40, 0],
    ]);
    expect(layout(state, A1)).toEqual([[0, 30, 50]]);
  });

  it('trims the start, moving the source in point with it', () => {
    const base = twoClips();
    const id = clipAt(base, V1, 0).id;
    const later = apply(base, {
      type: 'timeline.trim',
      sequenceId: SEQ,
      clipId: id,
      edge: 'start',
      delta: 10,
      ripple: false,
    });
    expect(layout(later, V1)[0]).toEqual([10, 40, 60]);
    const moved = apply(later, {
      type: 'timeline.trim',
      sequenceId: SEQ,
      clipId: id,
      edge: 'start',
      delta: -10,
      ripple: false,
    });
    expect(layout(moved, V1)[0]).toEqual([0, 50, 50]);
  });

  it('ripples: later clips follow the trimmed edge', () => {
    const base = twoClips();
    const id = clipAt(base, V1, 0).id;
    const end = apply(base, {
      type: 'timeline.trim',
      sequenceId: SEQ,
      clipId: id,
      edge: 'end',
      delta: -20,
      ripple: true,
    });
    expect(layout(end, V1)).toEqual([
      [0, 30, 50],
      [40, 40, 0],
    ]);
    const start = apply(base, {
      type: 'timeline.trim',
      sequenceId: SEQ,
      clipId: id,
      edge: 'start',
      delta: 20,
      ripple: true,
    });
    expect(layout(start, V1)).toEqual([
      [0, 30, 70],
      [40, 40, 0],
    ]);
  });

  it('refuses trims that overlap, run out of media or vanish', () => {
    const base = twoClips();
    const id = clipAt(base, V1, 0).id;
    expect(
      failure(base, {
        type: 'timeline.trim',
        sequenceId: SEQ,
        clipId: id,
        edge: 'end',
        delta: 11,
        ripple: false,
      }),
    ).toMatch(/overlap/);
    expect(
      failure(base, {
        type: 'timeline.trim',
        sequenceId: SEQ,
        clipId: id,
        edge: 'start',
        delta: -1,
        ripple: false,
      }),
    ).toMatch(/before the start of the timeline/);
    const late = clipAt(base, V1, 60).id;
    expect(
      failure(base, {
        type: 'timeline.trim',
        sequenceId: SEQ,
        clipId: late,
        edge: 'start',
        delta: -1,
        ripple: false,
      }),
    ).toMatch(/no more source media/);
    expect(
      failure(base, {
        type: 'timeline.trim',
        sequenceId: SEQ,
        clipId: late,
        edge: 'end',
        delta: 61,
        ripple: true,
      }),
    ).toMatch(/past the end of its media/);
    expect(
      failure(base, {
        type: 'timeline.trim',
        sequenceId: SEQ,
        clipId: id,
        edge: 'end',
        delta: -50,
        ripple: false,
      }),
    ).toMatch(/at least one frame/);
  });
});

describe('timeline.split', () => {
  it('splits linked clips at the playhead; the right halves share a new link', () => {
    const base = add(emptySequence(), 0, AV, 0, 100);
    const state = apply(base, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 40,
      clipIds: [clipAt(base, V1, 0).id],
      newIds: ids(3000),
    });
    expect(layout(state, V1)).toEqual([
      [0, 40, 0],
      [40, 60, 40],
    ]);
    expect(layout(state, A1)).toEqual([
      [0, 40, 0],
      [40, 60, 40],
    ]);
    const leftLink = clipAt(state, V1, 0).linkId;
    const rightLink = clipAt(state, V1, 40).linkId;
    expect(leftLink).toBe(clipAt(state, A1, 0).linkId);
    expect(rightLink).toBe(clipAt(state, A1, 40).linkId);
    expect(rightLink).not.toBe(leftLink);
  });

  it('can cut one track alone (the blade with ⌥): the partner stays whole', () => {
    const base = add(emptySequence(), 0, AV, 0, 100);
    const state = apply(base, {
      type: 'timeline.split',
      sequenceId: SEQ,
      at: 40,
      clipIds: [clipAt(base, A1, 0).id],
      newIds: ids(3000),
      linked: false,
    });
    expect(layout(state, V1)).toEqual([[0, 100, 0]]);
    expect(layout(state, A1)).toEqual([
      [0, 40, 0],
      [40, 60, 40],
    ]);
    // The left half stays with the picture; the cut-off piece is on its own.
    expect(clipAt(state, A1, 0).linkId).toBe(clipAt(state, V1, 0).linkId);
    expect(clipAt(state, A1, 40).linkId).toBeNull();
    expect(applyPatch(state, diffTimeline(state, base))).toEqual(base);
  });

  it('needs the playhead inside the clip', () => {
    const base = add(emptySequence(), 0, AV, 0, 100);
    expect(
      failure(base, {
        type: 'timeline.split',
        sequenceId: SEQ,
        at: 0,
        clipIds: [clipAt(base, V1, 0).id],
        newIds: ids(3000),
      }),
    ).toMatch(/inside the clip/);
  });
});

describe('timeline.delete', () => {
  it('deletes linked clips together, leaving a gap', () => {
    const base = add(emptySequence(), 0, AV, 0, 50);
    const state = apply(base, {
      type: 'timeline.delete',
      sequenceId: SEQ,
      clipIds: [clipAt(base, A1, 0).id],
      ripple: false,
    });
    expect(state.clips).toEqual([]);
  });

  it('ripple delete closes the gap on the edited (and linked) tracks only', () => {
    let state = add(emptySequence(), 0, VID, 0, 20, { audio: null });
    state = add(state, 20, AV, 0, 30, { idFrom: 2000 }); // linked V1/A1 [20,50)
    state = add(state, 0, SND, 0, 96_000, { video: null, audio: A2, idFrom: 3000 }); // A2 [0,50)
    state = apply(state, {
      type: 'timeline.delete',
      sequenceId: SEQ,
      clipIds: [clipAt(state, V1, 0).id],
      ripple: true,
    });
    expect(layout(state, V1)).toEqual([[0, 30, 0]]);
    expect(layout(state, A1)).toEqual([[0, 30, 0]]);
    expect(layout(state, A2)).toEqual([[0, 50, 0]]); // not linked: untouched
  });

  it("won't ripple through a clip in the way on a linked track", () => {
    let state = add(emptySequence(), 0, VID, 0, 20, { audio: null });
    state = add(state, 20, AV, 0, 30, { idFrom: 2000 }); // linked V1/A1 [20,50)
    state = add(state, 0, SND, 0, 9600, { video: null, audio: A1, idFrom: 3000 }); // A1 [0,5)
    expect(
      failure(state, {
        type: 'timeline.delete',
        sequenceId: SEQ,
        clipIds: [clipAt(state, V1, 0).id],
        ripple: true,
      }),
    ).toMatch(/A1 has a clip in the way/);
  });
});

describe('links and tracks', () => {
  it('links and unlinks clips', () => {
    let state = add(emptySequence(), 0, VID, 0, 10, { audio: null });
    state = add(state, 0, SND, 0, 19_200, { video: null, idFrom: 2000 });
    const both = [clipAt(state, V1, 0).id, clipAt(state, A1, 0).id];
    expect(
      failure(state, {
        type: 'timeline.setLink',
        sequenceId: SEQ,
        clipIds: both.slice(0, 1),
        linkId: uuid(500),
      }),
    ).toMatch(/at least two/);
    state = apply(state, {
      type: 'timeline.setLink',
      sequenceId: SEQ,
      clipIds: both,
      linkId: uuid(500),
    });
    expect(state.clips.every((clip) => clip.linkId === uuid(500))).toBe(true);
    state = apply(state, {
      type: 'timeline.setLink',
      sequenceId: SEQ,
      clipIds: both.slice(0, 1),
      linkId: null,
    });
    expect(state.clips.every((clip) => clip.linkId === null)).toBe(true); // a group of one is dissolved
  });

  it('adds a track in the middle and renumbers the rest', () => {
    const state = apply(emptySequence(), {
      type: 'track.add',
      sequenceId: SEQ,
      trackId: uuid(600),
      kind: 'video',
      index: 1,
      name: 'B-roll',
    });
    const order = state.tracks
      .filter((t) => t.kind === 'video')
      .sort((a, b) => a.index - b.index)
      .map((t) => t.name);
    expect(order).toEqual(['V1', 'B-roll', 'V2']);
    expect(
      failure(emptySequence(), {
        type: 'track.add',
        sequenceId: SEQ,
        trackId: uuid(600),
        kind: 'video',
        index: 3,
        name: 'X',
      }),
    ).toMatch(/only 2 video tracks/);
  });

  it('removes a track with its clips, unlinking partners elsewhere', () => {
    const base = add(emptySequence(), 0, AV, 0, 50);
    const state = apply(base, { type: 'track.remove', sequenceId: SEQ, trackId: V1 });
    expect(state.tracks.find((t) => t.name === 'V2')?.index).toBe(0);
    expect(layout(state, A1)).toEqual([[0, 50, 0]]);
    expect(clipAt(state, A1, 0).linkId).toBeNull();
    const lone = apply(state, { type: 'track.remove', sequenceId: SEQ, trackId: A2 });
    expect(failure(lone, { type: 'track.remove', sequenceId: SEQ, trackId: A1 })).toMatch(
      /at least one audio track/,
    );
  });

  it('locked tracks reject every change to their clips', () => {
    let state = add(emptySequence(), 0, AV, 0, 50);
    state = apply(state, { type: 'track.update', sequenceId: SEQ, trackId: A1, locked: true });
    const id = clipAt(state, V1, 0).id;
    expect(
      failure(state, {
        type: 'timeline.move',
        sequenceId: SEQ,
        clipIds: [id],
        delta: 5,
        trackOffset: { video: 0, audio: 0 },
        newIds: [],
      }),
    ).toBe('A1 is locked');
    expect(
      failure(state, { type: 'timeline.delete', sequenceId: SEQ, clipIds: [id], ripple: false }),
    ).toBe('A1 is locked');
    expect(failure(state, { type: 'track.remove', sequenceId: SEQ, trackId: A1 })).toBe(
      'A1 is locked',
    );
    // Renaming and unlocking a locked track are allowed.
    state = apply(state, {
      type: 'track.update',
      sequenceId: SEQ,
      trackId: A1,
      name: 'Dialogue',
      locked: false,
    });
    expect(state.tracks.find((t) => t.id === A1)).toMatchObject({
      name: 'Dialogue',
      locked: false,
    });
  });
});

describe('markers', () => {
  it('adds point and range markers, edits and removes them', () => {
    let state = apply(emptySequence(), {
      type: 'marker.add',
      sequenceId: SEQ,
      markerId: uuid(700),
      start: 25,
      duration: 0,
      note: 'Drop here',
      colour: 'amber',
    });
    state = apply(state, {
      type: 'marker.add',
      sequenceId: SEQ,
      markerId: uuid(701),
      start: 50,
      duration: 75,
      note: 'Slot 1',
      colour: 'sky',
    });
    expect(state.markers.map((m) => [m.start, m.duration, m.note])).toEqual([
      [25, 0, 'Drop here'],
      [50, 75, 'Slot 1'],
    ]);
    state = apply(state, {
      type: 'marker.update',
      sequenceId: SEQ,
      markerId: uuid(700),
      start: 30,
      colour: 'rose',
    });
    expect(state.markers[0]).toMatchObject({ start: 30, note: 'Drop here', colour: 'rose' });
    state = apply(state, { type: 'marker.remove', sequenceId: SEQ, markerIds: [uuid(701)] });
    expect(state.markers.map((m) => m.id)).toEqual([uuid(700)]);
  });

  it('rejects duplicate and unknown markers, and notes that are too long', () => {
    const base = apply(emptySequence(), {
      type: 'marker.add',
      sequenceId: SEQ,
      markerId: uuid(700),
      start: 0,
      duration: 0,
      note: '',
      colour: 'amber',
    });
    expect(
      failure(base, {
        type: 'marker.add',
        sequenceId: SEQ,
        markerId: uuid(700),
        start: 5,
        duration: 0,
        note: '',
        colour: 'amber',
      }),
    ).toMatch(/already exists/);
    expect(
      failure(base, { type: 'marker.update', sequenceId: SEQ, markerId: uuid(799), note: 'x' }),
    ).toMatch(/no longer exists/);
    expect(
      failure(base, { type: 'marker.remove', sequenceId: SEQ, markerIds: [uuid(799)] }),
    ).toMatch(/no longer exist/);
    expect(() =>
      TimelineCommandSchema.parse({
        type: 'marker.add',
        sequenceId: SEQ,
        markerId: uuid(702),
        start: 0,
        duration: 0,
        note: 'x'.repeat(2001),
        colour: 'amber',
      }),
    ).toThrow();
  });
});

describe('undo is exact (seeded random edits)', () => {
  /** Small deterministic PRNG so failures reproduce. */
  function random(seed: number): (max: number) => number {
    let s = seed >>> 0;
    return (max) => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s % max;
    };
  }

  function randomCommand(
    state: SequenceTimeline,
    pick: (max: number) => number,
    nextId: () => number,
  ): CommandInput {
    const clips = state.clips;
    const anyClip = clips[pick(Math.max(1, clips.length))];
    const pool = Array.from({ length: 12 }, () => uuid(nextId()));
    const choice = clips.length === 0 ? (pick(2) === 0 ? 0 : 8) : pick(23);
    const anyMarker = state.markers[pick(Math.max(1, state.markers.length))];
    const media = [AV, VID, SND][pick(3)] ?? AV;
    const facts = MEDIA.get(media);
    const length = facts?.length ?? 1;
    const sourceIn = pick(Math.max(1, length - 1));
    const sourceOut = sourceIn + 1 + pick(Math.max(1, length - sourceIn - 1));
    const clipId = anyClip?.id ?? uuid(1);
    switch (choice) {
      case 0:
        return {
          type: 'timeline.addClips',
          sequenceId: SEQ,
          mode: pick(2) === 0 ? 'insert' : 'overwrite',
          at: pick(400),
          items: [
            {
              mediaId: media,
              sourceIn,
              sourceOut,
              videoTrackId: [V1, V2][pick(2)] ?? V1,
              audioTrackId: [A1, A2][pick(2)] ?? A1,
            },
          ],
          newIds: pool,
        };
      case 1:
        return {
          type: 'timeline.move',
          sequenceId: SEQ,
          clipIds: [clipId],
          delta: pick(200) - 100,
          trackOffset: { video: pick(3) - 1, audio: pick(3) - 1 },
          newIds: pool,
        };
      case 2:
        return {
          type: 'timeline.trim',
          sequenceId: SEQ,
          clipId,
          edge: pick(2) === 0 ? 'start' : 'end',
          delta: pick(60) - 30,
          ripple: pick(2) === 0,
        };
      case 3:
        return {
          type: 'timeline.split',
          sequenceId: SEQ,
          at: (anyClip?.start ?? 0) + 1 + pick(Math.max(1, (anyClip?.duration ?? 2) - 1)),
          clipIds: [clipId],
          newIds: pool,
        };
      case 4:
        return {
          type: 'timeline.delete',
          sequenceId: SEQ,
          clipIds: [clipId],
          ripple: pick(2) === 0,
        };
      case 5:
        return {
          type: 'timeline.setLink',
          sequenceId: SEQ,
          clipIds: [clipId, clips[pick(clips.length)]?.id ?? clipId],
          linkId: pick(2) === 0 ? null : uuid(nextId()),
        };
      case 11:
        return {
          type: 'timeline.place',
          sequenceId: SEQ,
          placements: [
            {
              mediaId: media === SND ? VID : media,
              trackId: [V1, V2][pick(2)] ?? V1,
              at: pick(300),
              duration: 1 + pick(40),
              sourceIn: pick(50),
              ...(pick(2) === 0 ? {} : { transform: { scale: 3.16, x: 0, y: 0 } }),
            },
          ],
          newIds: pool,
        };
      case 19:
        return {
          type: 'timeline.roll',
          sequenceId: SEQ,
          clipId,
          edge: pick(2) === 0 ? 'start' : 'end',
          delta: pick(21) - 10,
        };
      case 20:
        return { type: 'timeline.slip', sequenceId: SEQ, clipId, delta: pick(21) - 10 };
      case 22: {
        const from = (anyClip?.start ?? 0) + pick(Math.max(1, (anyClip?.duration ?? 2) - 1));
        return {
          type: 'timeline.cutRanges',
          sequenceId: SEQ,
          clipId,
          ranges: [{ start: toFrames(from), end: toFrames(from + 1 + pick(5)) }],
          newIds: pool,
        };
      }
      case 21:
        return {
          type: 'clip.person',
          sequenceId: SEQ,
          clipIds: [clipId],
          person:
            pick(3) === 0
              ? null
              : {
                  front: pick(2) === 0,
                  fill: (['none', 'white', 'grey'] as const)[pick(3)] ?? 'none',
                  soften: pick(6),
                  grow: pick(9) - 4,
                  fixes:
                    pick(2) === 0 ? [] : [{ from: pick(10), to: 10 + pick(10), action: 'hide' }],
                },
        };
      case 18:
        return {
          type: 'clip.audio',
          sequenceId: SEQ,
          clipIds: [clipId],
          audio:
            pick(3) === 0
              ? null
              : {
                  gainDb: pick(13) - 6,
                  fadeIn: pick(10),
                  fadeOut: pick(10),
                  keys: pick(2) === 0 ? [] : [{ frame: pick(20), gainDb: -pick(12) }],
                  eq: { low: pick(5) - 2, mid: 0, high: pick(5) - 2 },
                  denoise: pick(2) === 0,
                  duckDb: pick(13),
                },
        };
      case 17:
        return {
          type: 'clip.effects',
          sequenceId: SEQ,
          clipId,
          effects:
            pick(3) === 0
              ? null
              : [
                  {
                    kind: (['zoomPunch', 'shake', 'flash', 'blurIn'] as const)[pick(4)] ?? 'flash',
                    at: pick(Math.max(1, anyClip?.duration ?? 1)),
                    duration: 1 + pick(20),
                    amount: pick(11) / 10,
                  },
                ],
        };
      case 16:
        return {
          type: 'clip.speed',
          sequenceId: SEQ,
          clipIds: [clipId],
          speed:
            pick(3) === 0
              ? null
              : pick(2) === 0
                ? { ease: 'linear', keys: [{ frame: 0, speed: [0.5, 2, 1.5][pick(3)] ?? 2 }] }
                : {
                    ease: 'smooth',
                    keys: [
                      { frame: 0, speed: 0.5 },
                      { frame: 1 + pick(20), speed: 1.5 },
                    ],
                  },
          keepSource: pick(2) === 0,
        };
      case 15:
        return {
          type: 'clip.transition',
          sequenceId: SEQ,
          items: [
            {
              clipId,
              transition:
                pick(4) === 0
                  ? null
                  : {
                      kind:
                        state.tracks.find((t) => t.id === anyClip?.trackId)?.kind === 'audio'
                          ? 'crossfade'
                          : 'dissolve',
                      duration: 2 + pick(20),
                    },
            },
          ],
        };
      case 14:
        return {
          type: 'clip.opacity',
          sequenceId: SEQ,
          clipIds: [clipId],
          opacity: pick(3) === 0 ? null : pick(11) / 10,
        };
      case 13:
        return {
          type: 'clip.colour',
          sequenceId: SEQ,
          clipIds: [clipId],
          colour:
            pick(3) === 0
              ? null
              : { ...NEUTRAL_COLOUR, exposure: pick(9) / 4 - 1, saturation: pick(41) - 20 },
        };
      case 12:
        return {
          type: 'clip.transform',
          sequenceId: SEQ,
          clipIds: [clipId],
          transform: pick(3) === 0 ? null : { scale: 0.5 + pick(30) / 10, x: pick(5) / 10, y: 0 },
        };
      case 8:
        return {
          type: 'marker.add',
          sequenceId: SEQ,
          markerId: uuid(nextId()),
          start: pick(400),
          duration: pick(3) === 0 ? 0 : pick(60),
          note: pick(2) === 0 ? '' : 'slot',
          colour: (['amber', 'sky', 'rose'] as const)[pick(3)] ?? 'amber',
        };
      case 9:
        return {
          type: 'marker.update',
          sequenceId: SEQ,
          markerId: anyMarker?.id ?? uuid(1),
          start: pick(400),
          note: 'moved',
        };
      case 10:
        return { type: 'marker.remove', sequenceId: SEQ, markerIds: [anyMarker?.id ?? uuid(1)] };
      case 6:
        return {
          type: 'track.update',
          sequenceId: SEQ,
          trackId: [V1, V2, A1, A2][pick(4)] ?? V1,
          locked: pick(4) === 0,
          muted: pick(2) === 0,
        };
      default:
        return {
          type: 'timeline.trim',
          sequenceId: SEQ,
          clipId,
          edge: 'end',
          delta: pick(20) - 10,
          ripple: true,
        };
    }
  }

  const sorted = (state: SequenceTimeline): SequenceTimeline => ({
    sequence: state.sequence,
    tracks: [...state.tracks].sort((a, b) => a.id.localeCompare(b.id)),
    clips: [...state.clips].sort((a, b) => a.id.localeCompare(b.id)),
    markers: [...state.markers].sort((a, b) => a.id.localeCompare(b.id)),
    texts: [...state.texts].sort((a, b) => a.id.localeCompare(b.id)),
  });

  it('every applied edit undoes to the exact previous state and redoes identically', () => {
    let applied = 0;
    let rejected = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const pick = random(seed);
      let counter = 10_000 + seed * 100_000;
      const nextId = (): number => ++counter;
      let state = emptySequence();
      for (let step = 0; step < 60; step++) {
        const input = randomCommand(state, pick, nextId);
        const result = run(state, input);
        if (!result.ok) {
          rejected++;
          continue;
        }
        applied++;
        const after = result.value;
        expect(checkTimeline(after, lookup)).toEqual({ ok: true, value: undefined });
        // Undo: the inverse patch restores the previous state record for record.
        const inverse = diffTimeline(after, state);
        expect(sorted(applyPatch(after, inverse))).toEqual(sorted(state));
        // The inverse is itself a valid command, as the engine stores it.
        const undone = run(after, { type: 'timeline.restore', sequenceId: SEQ, patch: inverse });
        expect(undone.ok && sorted(undone.value)).toEqual(sorted(state));
        // Redo: applying the same command again gives the same result (deterministic ids).
        const again = run(state, input);
        expect(again.ok && sorted(again.value)).toEqual(sorted(after));
        expect(isEmptyPatch(diffTimeline(after, again.ok ? again.value : state))).toBe(true);
        state = after;
      }
    }
    // Make sure the generator exercised real edits, not just rejections.
    expect(applied).toBeGreaterThan(300);
    expect(rejected).toBeGreaterThan(0);
  });
});
