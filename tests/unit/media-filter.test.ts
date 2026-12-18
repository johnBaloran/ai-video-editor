import { toFrames } from '../../src/shared/brand';
import type { SequenceTimeline } from '../../src/shared/model/timeline';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_BROWSER_STATE,
  dayLabel,
  folders,
  recordingDay,
  recordingDays,
  importsAsReference,
  usage,
  nextSelection,
  scopeToValue,
  valueToScope,
  visibleMedia,
} from '../../src/renderer/src/features/media-browser/filter';
import type { BrowserState } from '../../src/renderer/src/features/media-browser/filter';
import type { Collection, MediaItem } from '../../src/shared/model/media';

let counter = 0;
function item(overrides: Partial<MediaItem>): MediaItem {
  counter += 1;
  const id = `00000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`;
  return {
    id,
    path: `/footage/${overrides.fileName ?? 'clip.mp4'}`,
    fileName: 'clip.mp4',
    folder: '/footage',
    sizeBytes: 1000,
    kind: 'video',
    status: 'online',
    info: { container: 'mov', durationUs: 1_000_000, bitRate: null, video: null, audio: null },
    recordedAt: null,
    importedAt: '2026-12-09T10:00:00.000Z',
    favourite: false,
    role: 'footage',
    language: 'auto',
    displayName: null,
    tags: [],
    proxyRecommended: false,
    tempo: null,
    derived: {},
    ...overrides,
  };
}

const sunset = item({
  fileName: 'DJI_0010.MP4',
  tags: ['sunset', 'Lisbon'],
  recordedAt: '2026-06-02T19:00:00.000Z',
  favourite: true,
});
const cafe = item({
  fileName: 'DJI_0002.MP4',
  tags: ['cafe'],
  recordedAt: '2026-06-01T09:00:00.000Z',
  folder: '/footage/day1',
});
const song = item({
  fileName: 'track.wav',
  kind: 'audio',
  status: 'missing',
  info: { container: 'wav', durationUs: 180_000_000, bitRate: null, video: null, audio: null },
});
const media = [sunset, cafe, song];
const collections: Collection[] = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Opening', mediaIds: [cafe.id] },
];

const view = (browser: Partial<BrowserState>): string[] =>
  visibleMedia(media, collections, { ...DEFAULT_BROWSER_STATE, ...browser }).map((m) => m.fileName);

describe('visibleMedia', () => {
  it('sorts by recorded date by default (falling back to import date)', () => {
    expect(view({})).toEqual(['DJI_0002.MP4', 'DJI_0010.MP4', 'track.wav']);
  });

  it('sorts names naturally and can reverse', () => {
    expect(view({ sort: 'name' })).toEqual(['DJI_0002.MP4', 'DJI_0010.MP4', 'track.wav']);
    expect(view({ sort: 'duration', descending: true })[0]).toBe('track.wav');
  });

  it('searches name, tags and folder; every term must match', () => {
    expect(view({ search: 'sunset' })).toEqual(['DJI_0010.MP4']);
    expect(view({ search: 'lisbon sunset' })).toEqual(['DJI_0010.MP4']);
    expect(view({ search: 'lisbon cafe' })).toEqual([]);
    expect(view({ search: 'DAY1' })).toEqual(['DJI_0002.MP4']);
  });

  it('filters by scope', () => {
    expect(view({ scope: { kind: 'favourites' } })).toEqual(['DJI_0010.MP4']);
    expect(view({ scope: { kind: 'missing' } })).toEqual(['track.wav']);
    expect(view({ scope: { kind: 'audio' } })).toEqual(['track.wav']);
    expect(view({ scope: { kind: 'collection', collectionId: collections[0]?.id ?? '' } })).toEqual(
      ['DJI_0002.MP4'],
    );
    expect(view({ scope: { kind: 'folder', folder: '/footage/day1' } })).toEqual(['DJI_0002.MP4']);
  });

  it('lists distinct folders', () => {
    expect(folders(media)).toEqual(['/footage', '/footage/day1']);
  });
});

describe('references', () => {
  const reel = item({ fileName: 'reel.mp4', role: 'reference', favourite: true });
  const withReel = [...media, reel];
  const see = (browser: Partial<BrowserState>): string[] =>
    visibleMedia(withReel, collections, { ...DEFAULT_BROWSER_STATE, ...browser }).map(
      (m) => m.fileName,
    );

  it('appear only in the References scope, never mixed in with footage', () => {
    expect(see({ scope: { kind: 'all' } })).not.toContain('reel.mp4');
    expect(see({ scope: { kind: 'favourites' } })).toEqual(['DJI_0010.MP4']);
    expect(see({ scope: { kind: 'video' } })).not.toContain('reel.mp4');
    expect(see({ scope: { kind: 'references' } })).toEqual(['reel.mp4']);
  });

  it('imports from the References scope come in as references', () => {
    expect(importsAsReference({ kind: 'references' })).toBe(true);
    expect(importsAsReference({ kind: 'all' })).toBe(false);
  });
});

describe('scope values', () => {
  it('round-trip through select values', () => {
    for (const scope of [
      { kind: 'all' },
      { kind: 'missing' },
      { kind: 'references' },
      { kind: 'collection', collectionId: 'abc' },
      { kind: 'folder', folder: '/a:b/c' },
    ] as const) {
      expect(valueToScope(scopeToValue(scope))).toEqual(scope);
    }
    expect(valueToScope('nonsense')).toEqual({ kind: 'all' });
  });
});

describe('nextSelection', () => {
  const ids = ['a', 'b', 'c', 'd'];
  it('selects one on plain click', () => {
    expect(nextSelection(['a', 'b'], ids, 'c', { toggle: false, range: false })).toEqual(['c']);
  });
  it('toggles with ⌘', () => {
    expect(nextSelection(['a'], ids, 'c', { toggle: true, range: false })).toEqual(['a', 'c']);
    expect(nextSelection(['a', 'c'], ids, 'a', { toggle: true, range: false })).toEqual(['c']);
  });
  it('selects a range with ⇧ from the last selected item', () => {
    expect(nextSelection(['b'], ids, 'd', { toggle: false, range: true })).toEqual(['b', 'c', 'd']);
    expect(nextSelection(['d'], ids, 'b', { toggle: false, range: true })).toEqual(['b', 'c', 'd']);
  });
});

describe('usage', () => {
  const sequence = (name: string, mediaIds: string[]): SequenceTimeline => ({
    sequence: {
      id: '00000000-0000-4000-8000-000000000001',
      name,
      frameRate: { num: 30, den: 1 },
      width: 1920,
      height: 1080,
      sampleRate: 48_000,
      createdAt: '2026-12-09T12:00:00.000Z',
    },
    tracks: [],
    clips: mediaIds.map((mediaId, index) => ({
      id: `00000000-0000-4000-8000-${String(100 + index).padStart(12, '0')}`,
      trackId: '00000000-0000-4000-8000-000000000002',
      mediaId,
      start: toFrames(index * 10),
      duration: toFrames(10),
      sourceIn: toFrames(0),
      linkId: null,
    })),
    markers: [],
    texts: [],
  });

  it('lists the sequences that use each item, once per sequence', () => {
    const uses = usage([sequence('Main', ['a', 'a', 'b']), sequence('Reel', ['a'])]);
    expect(uses.get('a')).toEqual(['Main', 'Reel']);
    expect(uses.get('b')).toEqual(['Main']);
    expect(uses.get('c')).toBeUndefined();
  });
});

describe('recording days', () => {
  it('groups footage by the local day it was recorded, newest first, and filters by it', () => {
    expect(recordingDay(song)).toBeNull(); // the camera didn't say
    expect(recordingDays(media)).toEqual([
      { day: '2026-06-02', count: 1 },
      { day: '2026-06-01', count: 1 },
    ]);
    expect(view({ scope: { kind: 'day', day: '2026-06-01' } })).toEqual(['DJI_0002.MP4']);
    expect(valueToScope(scopeToValue({ kind: 'day', day: '2026-06-01' }))).toEqual({
      kind: 'day',
      day: '2026-06-01',
    });
    expect(dayLabel('2026-12-10')).toBe('Thu 10 Dec 2026');
  });
});
