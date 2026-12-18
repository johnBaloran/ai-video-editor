import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { MediaItem } from '../../src/shared/model/media';
import type { SequenceTimeline, Track } from '../../src/shared/model/timeline';
import {
  dropCommand,
  emptySlots,
  fillCommand,
  slotAt,
  slotFill,
  sourceRange,
  libraryLookup,
  preview,
  trackOffset,
} from '../../src/renderer/src/features/timeline/edits';
import {
  clampDelta,
  fitZoom,
  laneAt,
  laneLayout,
  MAX_ZOOM,
  rulerStep,
  snapDelta,
  snapTargets,
  xToBoundary,
  xToFrame,
} from '../../src/renderer/src/features/timeline/geometry';

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const SEQ = uuid(1);

function track(n: number, kind: 'video' | 'audio', index: number, name: string): Track {
  return {
    id: uuid(n),
    sequenceId: SEQ,
    kind,
    index,
    name,
    locked: false,
    hidden: false,
    muted: false,
  };
}

const TRACKS = [
  track(2, 'video', 0, 'V1'),
  track(3, 'video', 1, 'V2'),
  track(4, 'audio', 0, 'A1'),
  track(5, 'audio', 1, 'A2'),
];

const SEQUENCE: SequenceTimeline = {
  sequence: {
    id: SEQ,
    name: 'Sequence 1',
    frameRate: { num: 25, den: 1 },
    width: 1920,
    height: 1080,
    sampleRate: 48_000,
    createdAt: '2026-12-09T12:00:00.000Z',
  },
  tracks: TRACKS,
  clips: [],
  markers: [],
  texts: [],
};

describe('geometry', () => {
  it('converts between pixels and frames', () => {
    expect(xToFrame(29.9, 10)).toBe(2);
    expect(xToBoundary(25, 10)).toBe(3);
    expect(xToFrame(-5, 10)).toBe(0);
  });

  it('stacks video tracks above audio, highest video track first', () => {
    const lanes = laneLayout(TRACKS);
    expect(lanes.map((lane) => lane.track.name)).toEqual(['V2', 'V1', 'A1', 'A2']);
    expect(laneAt(lanes, 61)?.track.name).toBe('V1');
    expect(laneAt(lanes, 10_000)).toBeUndefined();
  });

  it('picks ruler steps that keep labels apart', () => {
    expect(rulerStep(20, { num: 25, den: 1 })).toBe(5); // 100 px apart
    expect(rulerStep(1, { num: 30000, den: 1001 })).toBe(150); // 5 s at nominal 30
  });

  it('snaps whichever edge is nearest a target, within the threshold', () => {
    const targets = [0, 100, 250];
    expect(snapDelta([10, 50], 47, targets, 4)).toBe(50); // end 97 → 100
    expect(snapDelta([10, 50], 30, targets, 4)).toBe(30); // nothing near
    expect(snapDelta([10], -8, targets, 4)).toBe(-10); // start → 0
  });

  it('collects snap targets from other clips, the playhead and zero', () => {
    const clips = [
      {
        id: uuid(10),
        trackId: TRACKS[0]?.id ?? '',
        mediaId: uuid(20),
        start: toFrames(10),
        duration: toFrames(5),
        sourceIn: toFrames(0),
        linkId: null,
      },
    ];
    expect(snapTargets(clips, new Set(), 42).sort((a, b) => a - b)).toEqual([0, 10, 15, 42]);
    expect(snapTargets(clips, new Set([uuid(10)]), 42).sort((a, b) => a - b)).toEqual([0, 42]);
  });

  it('clamps a drag to the furthest valid amount', () => {
    expect(clampDelta(100, (d) => d <= 37)).toBe(37);
    expect(clampDelta(-100, (d) => d >= -12)).toBe(-12);
    expect(clampDelta(5, () => true)).toBe(5);
  });

  it('fits the sequence into the view', () => {
    expect(fitZoom(1000, 950)).toBeCloseTo(0.9025);
    expect(fitZoom(1, 10_000)).toBe(MAX_ZOOM);
  });
});

const item: MediaItem = {
  id: uuid(30),
  path: '/clips/a.mp4',
  fileName: 'a.mp4',
  folder: '/clips',
  sizeBytes: 1,
  kind: 'video',
  status: 'online',
  info: {
    container: 'mov',
    durationUs: 4_000_000,
    bitRate: null,
    video: {
      codec: 'h264',
      profile: null,
      width: 1920,
      height: 1080,
      rotation: 0,
      frameRate: { num: 25, den: 1 },
      variableFrameRate: false,
      pixelFormat: null,
      bitDepth: 8,
      colorSpace: null,
      colorTransfer: null,
      colorPrimaries: null,
      colorRange: null,
      hdr: false,
    },
    audio: { codec: 'aac', sampleRate: 48_000, channels: 2, channelLayout: null },
  },
  recordedAt: null,
  importedAt: '2026-12-09T12:00:00.000Z',
  favourite: false,
  role: 'footage',
  language: 'auto',
  displayName: null,
  tags: [],
  proxyRecommended: false,
  tempo: null,
  derived: {},
};
const lookup = libraryLookup([item]);
const ids = Array.from({ length: 10 }, (_, i) => uuid(100 + i));

describe('drops and moves from the UI', () => {
  it('drops picture on the hovered video track and sound on the matching audio track', () => {
    const command = dropCommand(SEQUENCE, [item], 25, TRACKS[1], 'overwrite', lookup, ids);
    expect(command?.items).toEqual([
      {
        mediaId: item.id,
        sourceIn: 0,
        sourceOut: 100,
        videoTrackId: uuid(3),
        audioTrackId: uuid(5),
      },
    ]);
    const result = command === null ? null : preview(SEQUENCE, command, lookup);
    expect(result?.clips.map((clip) => [clip.trackId, clip.start, clip.duration])).toEqual([
      [uuid(3), 25, 100],
      [uuid(5), 25, 100],
    ]);
  });

  it('falls back to A1 when there is no matching audio track', () => {
    const fewer = { ...SEQUENCE, tracks: TRACKS.filter((t) => t.name !== 'A2') };
    const command = dropCommand(fewer, [item], 0, TRACKS[1], 'overwrite', lookup, ids);
    expect(command?.items[0]?.audioTrackId).toBe(uuid(4));
  });

  it('works out the track offset only within the dragged clip’s kind', () => {
    expect(trackOffset(SEQUENCE, uuid(2), uuid(3))).toEqual({ video: 1, audio: 0 });
    expect(trackOffset(SEQUENCE, uuid(4), uuid(5))).toEqual({ video: 0, audio: 1 });
    expect(trackOffset(SEQUENCE, uuid(2), uuid(5))).toEqual({ video: 0, audio: 0 });
    expect(trackOffset(SEQUENCE, uuid(2), null)).toEqual({ video: 0, audio: 0 });
  });
});

describe('recipe slots', () => {
  const marker = (n: number, start: number, duration: number) => ({
    id: uuid(n),
    sequenceId: SEQ,
    start: toFrames(start),
    duration: toFrames(duration),
    note: '',
    colour: 'sky' as const,
  });
  const withSlots: SequenceTimeline = {
    ...SEQUENCE,
    markers: [marker(40, 0, 25), marker(41, 25, 50), marker(42, 75, 25), marker(43, 10, 0)],
    clips: [
      {
        id: uuid(50),
        trackId: uuid(2),
        mediaId: uuid(30),
        start: toFrames(30),
        duration: toFrames(10),
        sourceIn: toFrames(0),
        linkId: null,
      },
    ],
  };

  it('finds the slot under the pointer and the empty slots on a track', () => {
    expect(slotAt(withSlots, 30)?.id).toBe(uuid(41));
    expect(slotAt(withSlots, 10)?.id).toBe(uuid(40)); // point markers aren't slots
    expect(slotAt(withSlots, 200)).toBeUndefined();
    expect(emptySlots(withSlots, uuid(2)).map((m) => m.id)).toEqual([uuid(40), uuid(42)]);
    expect(emptySlots(withSlots, uuid(3))).toHaveLength(3);
  });

  it('fills from the in-mark, moved earlier if the slot would run past the end', () => {
    const facts = lookup(item.id);
    if (facts === undefined) {
      throw new Error('no facts');
    }
    const slot = marker(60, 0, 50); // 50 frames at 25 fps; the item has 100 source frames
    expect(
      slotFill(slot, item, facts, { in: 20, out: null }, { num: 25, den: 1 }, { num: 25, den: 1 }),
    ).toEqual({ sourceIn: 20, duration: 50 });
    expect(
      slotFill(slot, item, facts, { in: 80, out: null }, { num: 25, den: 1 }, { num: 25, den: 1 }),
    ).toEqual({ sourceIn: 50, duration: 50 });
    // A slot longer than the whole item is filled as far as it goes.
    expect(
      slotFill(
        marker(61, 0, 150),
        item,
        facts,
        undefined,
        { num: 25, den: 1 },
        { num: 25, den: 1 },
      ),
    ).toEqual({ sourceIn: 0, duration: 100 });
  });

  it('holds a still for 5 seconds when first placed, whatever the marks say', () => {
    const still: MediaItem = {
      ...item,
      id: uuid(32),
      kind: 'image',
      info: { ...item.info, durationUs: 0, audio: null },
    };
    const facts = libraryLookup([still])(still.id);
    expect(facts?.still).toBe(true);
    expect(facts?.length).toBe(25 * 24 * 60 * 60);
    if (facts === undefined) {
      throw new Error('no facts');
    }
    expect(sourceRange(still, facts, { in: 10, out: 20 }, { num: 25, den: 1 })).toEqual({
      sourceIn: 0,
      sourceOut: 125,
    });
  });

  it('fills slots in order, one clip each, skipping sound-only media', () => {
    const song: MediaItem = {
      ...item,
      id: uuid(31),
      kind: 'audio',
      info: { ...item.info, video: null },
    };
    const both = libraryLookup([item, song]);
    const command = fillCommand(
      withSlots,
      emptySlots(withSlots, uuid(2)),
      [song, item],
      uuid(2),
      both,
      () => undefined,
      { num: 25, den: 1 },
    );
    expect(command?.placements).toEqual([
      { mediaId: item.id, trackId: uuid(2), at: 0, sourceIn: 0, duration: 25 },
    ]);
    expect(
      fillCommand(withSlots, [], [item], uuid(2), both, () => undefined, { num: 25, den: 1 }),
    ).toBeNull();
  });

  it('fills a vertical frame with landscape footage', () => {
    const vertical = {
      ...withSlots,
      sequence: { ...withSlots.sequence, width: 1080, height: 1920 },
    };
    const command = fillCommand(
      vertical,
      emptySlots(vertical, uuid(2)),
      [item],
      uuid(2),
      lookup,
      () => undefined,
      { num: 25, den: 1 },
    );
    expect(command?.placements[0]?.transform).toEqual({ scale: 3.1605, x: 0, y: 0 });
  });
});
