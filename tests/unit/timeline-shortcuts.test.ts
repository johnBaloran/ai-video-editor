import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { MediaItem } from '../../src/shared/model/media';
import type { SequenceTimeline } from '../../src/shared/model/timeline';
import type { MediaFacts } from '../../src/shared/timeline/media-facts';
import { editPoints, sourceRange } from '../../src/renderer/src/features/timeline/edits';
import { timelineAction } from '../../src/renderer/src/features/timeline/keymap';
import type { KeyInput } from '../../src/renderer/src/features/timeline/keymap';

const key = (k: string, mods: Partial<Omit<KeyInput, 'key'>> = {}): KeyInput => ({
  key: k,
  meta: false,
  shift: false,
  alt: false,
  ...mods,
});

describe('timeline keymap', () => {
  it('maps playback and navigation keys', () => {
    expect(timelineAction(key(' '))).toEqual({ type: 'playPause' });
    expect(timelineAction(key('L'))).toEqual({ type: 'play' });
    expect(timelineAction(key('k'))).toEqual({ type: 'pause' });
    expect(timelineAction(key('ArrowRight'))).toEqual({ type: 'step', frames: 1 });
    expect(timelineAction(key('ArrowLeft', { shift: true }))).toEqual({
      type: 'step',
      frames: -10,
    });
    expect(timelineAction(key('ArrowUp'))).toEqual({ type: 'previousEdit' });
    expect(timelineAction(key('End'))).toEqual({ type: 'toEnd' });
  });

  it('maps editing keys', () => {
    expect(timelineAction(key('k', { meta: true }))).toEqual({ type: 'split' });
    expect(timelineAction(key('b', { meta: true }))).toEqual({ type: 'split' });
    expect(timelineAction(key('Backspace'))).toEqual({ type: 'delete', ripple: false });
    expect(timelineAction(key('Delete', { shift: true }))).toEqual({
      type: 'delete',
      ripple: true,
    });
    expect(timelineAction(key('ArrowRight', { alt: true }))).toEqual({ type: 'nudge', frames: 1 });
    expect(timelineAction(key('ArrowLeft', { alt: true, shift: true }))).toEqual({
      type: 'nudge',
      frames: -10,
    });
    expect(timelineAction(key(','))).toEqual({ type: 'placeSource', mode: 'insert' });
    expect(timelineAction(key('.'))).toEqual({ type: 'placeSource', mode: 'overwrite' });
    expect(timelineAction(key('a', { meta: true }))).toEqual({ type: 'selectAll' });
    expect(timelineAction(key('m'))).toEqual({ type: 'addMarker', range: false });
    expect(timelineAction(key('M', { shift: true }))).toEqual({ type: 'addMarker', range: true });
    expect(timelineAction(key('ArrowUp', { alt: true }))).toEqual({ type: 'previousMarker' });
    expect(timelineAction(key('ArrowDown', { alt: true }))).toEqual({ type: 'nextMarker' });
  });

  it('leaves other keys (and other ⌘ shortcuts like ⌘Z) alone', () => {
    expect(timelineAction(key('z', { meta: true }))).toBeNull();
    expect(timelineAction(key('q'))).toBeNull();
  });
});

describe('source ranges from marks', () => {
  const video = (rate: { num: number; den: number }): MediaItem['info'] => ({
    container: 'mov',
    durationUs: 10_000_000,
    bitRate: null,
    video: {
      codec: 'h264',
      profile: null,
      width: 1920,
      height: 1080,
      rotation: 0,
      frameRate: rate,
      variableFrameRate: false,
      pixelFormat: null,
      bitDepth: 8,
      colorSpace: null,
      colorTransfer: null,
      colorPrimaries: null,
      colorRange: null,
      hdr: false,
    },
    audio: null,
  });
  const item = (info: MediaItem['info']): MediaItem => ({
    id: 'm',
    path: '/a',
    fileName: 'a',
    folder: '/',
    sizeBytes: 1,
    kind: info.video === null ? 'audio' : 'video',
    status: 'online',
    info,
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
  });
  const project = { num: 30, den: 1 };

  it('uses the marked frames, out inclusive', () => {
    const facts: MediaFacts = {
      id: 'm',
      hasVideo: true,
      hasAudio: false,
      rate: { num: 25, den: 1 },
      length: toFrames(250),
      reference: false,
    };
    const it_ = item(video({ num: 25, den: 1 }));
    expect(sourceRange(it_, facts, { in: 10, out: 30 }, project)).toEqual({
      sourceIn: 10,
      sourceOut: 31,
    });
    expect(sourceRange(it_, facts, { in: 10, out: null }, project)).toEqual({
      sourceIn: 10,
      sourceOut: 250,
    });
    expect(sourceRange(it_, facts, undefined, project)).toEqual({ sourceIn: 0, sourceOut: 250 });
    // Out before in: fall back to the whole item rather than place nothing.
    expect(sourceRange(it_, facts, { in: 30, out: 10 }, project)).toEqual({
      sourceIn: 0,
      sourceOut: 250,
    });
  });

  it('converts sound-only marks (viewer frames at the project rate) to samples', () => {
    const facts: MediaFacts = {
      id: 'm',
      hasVideo: false,
      hasAudio: true,
      rate: { num: 48_000, den: 1 },
      length: toFrames(480_000),
      reference: false,
    };
    const audioItem = item({
      ...video(project),
      video: null,
      audio: { codec: 'pcm', sampleRate: 48_000, channels: 2, channelLayout: null },
    });
    expect(sourceRange(audioItem, facts, { in: 30, out: 59 }, project)).toEqual({
      sourceIn: 48_000,
      sourceOut: 96_000,
    });
  });
});

describe('edit points', () => {
  it('lists clip boundaries and zero, sorted and unique', () => {
    const clip = (start: number, duration: number) => ({
      id: String(start),
      trackId: 't',
      mediaId: 'm',
      start: toFrames(start),
      duration: toFrames(duration),
      sourceIn: toFrames(0),
      linkId: null,
    });
    const state: SequenceTimeline = {
      sequence: {
        id: 's',
        name: 'S',
        frameRate: { num: 30, den: 1 },
        width: 1,
        height: 1,
        sampleRate: 48_000,
        createdAt: '2026-12-09T12:00:00.000Z',
      },
      tracks: [],
      clips: [clip(10, 20), clip(30, 5), clip(50, 10)],
      markers: [],
      texts: [],
    };
    expect(editPoints(state)).toEqual([0, 10, 30, 35, 50, 60]);
  });
});
