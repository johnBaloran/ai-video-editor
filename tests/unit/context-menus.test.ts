import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import { ContextMenuSchema } from '../../src/shared/context-menu';
import type { MediaItem } from '../../src/shared/model/media';
import type { Clip, SequenceTimeline, Track } from '../../src/shared/model/timeline';
import { timelineAction } from '../../src/renderer/src/features/timeline/keymap';
import type { KeyInput } from '../../src/renderer/src/features/timeline/keymap';
import { toWire } from '../../src/renderer/src/lib/menu-entries';
import type { MenuEntry, MenuItem } from '../../src/renderer/src/lib/menu-entries';
import { clipMenu, trackMenu } from '../../src/renderer/src/features/timeline/timeline-menus';
import type { TimelineMenuContext } from '../../src/renderer/src/features/timeline/timeline-menus';
import { mediaMenu } from '../../src/renderer/src/features/media-browser/media-menu';
import { soloed } from '../../src/renderer/src/features/program/solo';

const SEQ = '00000000-0000-4000-8000-000000000001';
const V1 = '00000000-0000-4000-8000-0000000000a1';
const A1 = '00000000-0000-4000-8000-0000000000a2';
const A2 = '00000000-0000-4000-8000-0000000000a3';
const CLIP_MEDIA = '00000000-0000-4000-8000-0000000000b1';
const SONG = '00000000-0000-4000-8000-0000000000b2';
const LINK = '00000000-0000-4000-8000-0000000000c1';

const track = (id: string, kind: 'video' | 'audio', index: number, name: string): Track => ({
  id,
  sequenceId: SEQ,
  kind,
  index,
  name,
  locked: false,
  hidden: false,
  muted: false,
});
const clip = (id: string, trackId: string, mediaId: string, extra: Partial<Clip> = {}): Clip => ({
  id,
  trackId,
  mediaId,
  start: toFrames(0),
  duration: toFrames(100),
  sourceIn: toFrames(0),
  linkId: null,
  ...extra,
});
const picture = clip('00000000-0000-4000-8000-0000000000d1', V1, CLIP_MEDIA, { linkId: LINK });
const sound = clip('00000000-0000-4000-8000-0000000000d2', A1, CLIP_MEDIA, { linkId: LINK });
const song = clip('00000000-0000-4000-8000-0000000000d3', A2, SONG);
const sequence: SequenceTimeline = {
  sequence: {
    id: SEQ,
    name: 'Reel',
    frameRate: { num: 30, den: 1 },
    width: 1920,
    height: 1080,
    sampleRate: 48_000,
    createdAt: '2026-12-17T10:00:00.000Z',
  },
  tracks: [track(V1, 'video', 0, 'V1'), track(A1, 'audio', 0, 'A1'), track(A2, 'audio', 1, 'A2')],
  clips: [picture, sound, song],
  markers: [],
  texts: [],
};

function media(id: string, video: boolean, extra: Partial<MediaItem> = {}): MediaItem {
  return {
    id,
    path: `/footage/${id}.mp4`,
    fileName: `${id}.mp4`,
    folder: '/footage',
    sizeBytes: 1,
    kind: video ? 'video' : 'audio',
    status: 'online',
    info: {
      container: 'mov',
      durationUs: 10_000_000,
      bitRate: null,
      video: video
        ? {
            codec: 'hevc',
            profile: null,
            width: 3840,
            height: 2160,
            rotation: 0,
            frameRate: { num: 30, den: 1 },
            variableFrameRate: false,
            pixelFormat: null,
            bitDepth: null,
            colorSpace: null,
            colorTransfer: null,
            colorPrimaries: null,
            colorRange: null,
            hdr: false,
          }
        : null,
      audio: { codec: 'aac', sampleRate: 48_000, channels: 2, channelLayout: null },
    },
    recordedAt: null,
    importedAt: '2026-12-17T10:00:00.000Z',
    favourite: false,
    role: 'footage',
    language: 'auto',
    displayName: null,
    tags: [],
    proxyRecommended: false,
    tempo: null,
    derived: {},
    ...extra,
  };
}

const context = (overrides: Partial<TimelineMenuContext> = {}): TimelineMenuContext => ({
  sequence,
  selection: [picture.id],
  playhead: 50,
  media: new Map([
    [CLIP_MEDIA, media(CLIP_MEDIA, true)],
    [SONG, media(SONG, false)],
  ]),
  gradeCopied: false,
  clipsCopied: false,
  soloTrackId: null,
  ...overrides,
});

/** Flattens a menu to its items (submenus included), by label. */
function items<A>(menu: readonly MenuEntry<A>[]): Map<string, MenuItem<A>> {
  const out = new Map<string, MenuItem<A>>();
  for (const entry of menu) {
    if (entry.kind === 'item') {
      out.set(entry.label, entry);
    } else if (entry.kind === 'submenu') {
      for (const child of entry.items) {
        if (child.kind === 'item') {
          out.set(`${entry.label} › ${child.label}`, child);
        }
      }
    }
  }
  return out;
}

const key = (k: string, meta = false): KeyInput => ({ key: k, meta, shift: false, alt: false });

describe('timeline clip menus', () => {
  it('a picture clip offers editing, link, speed, frame, marker, grade and reveal', () => {
    const menu = items(clipMenu(context(), picture));
    expect([...menu.keys()]).toEqual([
      'Split at playhead',
      'Copy',
      'Delete',
      'Ripple delete',
      'Unlink audio',
      'Speed › 25%',
      'Speed › 50%',
      'Speed › Normal (100%)',
      'Speed › 200%',
      'Speed › 400%',
      'Fit frame',
      'Fill frame',
      'Add marker',
      'Copy grade',
      'Paste grade',
      'Show in media browser',
    ]);
    expect(menu.get('Speed › Normal (100%)')?.checked).toBe(true);
    expect(menu.get('Copy grade')?.disabled).toBe('This clip has no grade');
    expect(menu.get('Paste grade')?.disabled).toBe('Copy a clip’s grade first');
    expect(
      items(clipMenu(context({ gradeCopied: true }), picture)).get('Paste grade')?.disabled,
    ).toBeUndefined();
  });

  it('every item runs the same action as its shortcut', () => {
    const menu = items(clipMenu(context(), picture));
    for (const [label, shortcut] of [
      ['Split at playhead', 'k'],
      ['Copy', 'c'],
    ] as const) {
      const entry = menu.get(label);
      expect(entry?.action).toEqual({ type: 'run', action: timelineAction(key(shortcut, true)) });
    }
    expect(menu.get('Delete')?.action).toEqual({
      type: 'run',
      action: timelineAction(key('Backspace')),
    });
    expect(menu.get('Add marker')?.action).toEqual({
      type: 'run',
      action: timelineAction(key('m')),
    });
    expect(menu.get('Split at playhead')?.shortcut).toBe('CmdOrCtrl+K');
  });

  it('says why an item is off: playhead outside the clip, locked track', () => {
    const outside = items(clipMenu(context({ playhead: 400 }), picture));
    expect(outside.get('Split at playhead')?.disabled).toBe(
      'Move the playhead over the clip to split it there',
    );
    const locked = {
      ...sequence,
      tracks: sequence.tracks.map((t) => (t.id === V1 ? { ...t, locked: true } : t)),
    };
    const menu = items(clipMenu(context({ sequence: locked }), picture));
    expect(menu.get('Delete')?.disabled).toBe('The track is locked');
    expect(menu.get('Speed')?.disabled).toBe('The track is locked');
  });

  it('a sound clip offers fades, volume and unlink; music adds Start song here', () => {
    const voice = items(clipMenu(context({ selection: [sound.id] }), sound));
    expect(voice.has('Unlink from picture')).toBe(true);
    expect(voice.has('Fade in (1 s)')).toBe(true);
    expect(voice.get('Volume › 0 dB (as recorded)')?.checked).toBe(true);
    expect(voice.has('Start song here')).toBe(false); // it's a clip's own sound, not a song
    const music = items(clipMenu(context({ selection: [song.id] }), song));
    expect(music.has('Unlink from picture')).toBe(false);
    expect(music.get('Start song here')?.action).toEqual({ type: 'startSong' });
    expect(music.get('Fade out (1 s)')?.action).toEqual({ type: 'fade', edge: 'out', on: true });
  });
});

describe('track menus', () => {
  it('empty space: paste (once something is copied), title, marker', () => {
    const menu = items(trackMenu(context(), null));
    expect([...menu.keys()]).toEqual(['Paste', 'Add title', 'Add marker']);
    expect(menu.get('Paste')?.disabled).toBe('Copy clips first (⌘C)');
    expect(menu.get('Paste')?.action).toEqual({
      type: 'run',
      action: timelineAction(key('v', true)),
    });
  });

  it('a track header adds mute or hide, solo for sound, and lock', () => {
    const audio = items(trackMenu(context({ soloTrackId: A2 }), sequence.tracks[2] ?? null));
    expect(audio.get('Mute track')?.action).toEqual({ type: 'track', change: { muted: true } });
    expect(audio.get('Solo')?.checked).toBe(true);
    expect(audio.has('Lock track')).toBe(true);
    const video = items(trackMenu(context(), sequence.tracks[0] ?? null));
    expect(video.has('Hide track')).toBe(true);
    expect(video.has('Solo')).toBe(false);
  });

  it('solo mutes the other sound tracks for the preview only', () => {
    const playing = soloed(sequence, A2);
    expect(playing.tracks.map((t) => t.muted)).toEqual([false, true, false]);
    expect(soloed(sequence, null)).toBe(sequence);
  });
});

describe('media menus', () => {
  const clipItem = media(CLIP_MEDIA, true);
  const songItem = media(SONG, false);

  it('one clip: place, open, jobs, language, rename, reveal, remove', () => {
    const menu = items(mediaMenu([clipItem], { hasSequence: true }));
    expect([...menu.keys()]).toEqual([
      'Add to timeline at playhead',
      'Open in Source viewer',
      'Transcribe',
      'Analyse shots',
      'Set language › Auto',
      'Set language › English',
      'Set language › Tagalog',
      'Set language › Taglish',
      'Rename…',
      'Show in Finder',
      'Remove from project',
    ]);
    expect(menu.get('Set language › Auto')?.checked).toBe(true);
    expect(menu.get('Remove from project')?.shortcut).toBe('Backspace');
  });

  it('many: counts what each job will run on, and says why when nothing fits', () => {
    const menu = items(mediaMenu([clipItem, songItem], { hasSequence: true }));
    expect(menu.has('Transcribe (2)')).toBe(true);
    expect(menu.has('Analyse shots (1)')).toBe(true); // a song has no shots
    expect(menu.get('Rename…')?.disabled).toBe('Rename one item at a time');
    const songOnly = items(mediaMenu([songItem], { hasSequence: false }));
    expect(songOnly.get('Analyse shots')?.disabled).toBe('Only video footage has shots');
    expect(songOnly.get('Add to timeline at playhead')?.disabled).toBe(
      'Open or create a sequence first',
    );
    const reference = items(mediaMenu([{ ...clipItem, role: 'reference' }], { hasSequence: true }));
    expect(reference.get('Add to timeline at playhead')?.disabled).toContain('References');
  });
});

describe('menu wire format', () => {
  it('sends ids and labels only, and maps the chosen id back to its action', () => {
    const { items: wire, actions } = toWire(mediaMenu([clipItem()], { hasSequence: true }));
    expect(ContextMenuSchema.safeParse(wire).success).toBe(true);
    const first = wire[0];
    expect(first?.kind === 'item' ? actions.get(first.id) : null).toEqual({ type: 'place' });
    const submenu = wire.find((entry) => entry.kind === 'submenu');
    const english = submenu?.kind === 'submenu' ? submenu.items[1] : undefined;
    expect(english?.kind === 'item' ? actions.get(english.id) : null).toEqual({
      type: 'language',
      language: 'en',
    });
  });

  it('rejects shortcuts that aren’t accelerators', () => {
    const bad = [
      {
        kind: 'item',
        id: '0',
        label: 'x',
        accelerator: '<script>',
        disabledReason: null,
        checked: null,
      },
    ];
    expect(ContextMenuSchema.safeParse(bad).success).toBe(false);
  });
});

function clipItem(): MediaItem {
  return media(CLIP_MEDIA, true);
}

describe('new shortcuts', () => {
  it('B and V switch tools; ⌘C and ⌘V copy and paste', () => {
    expect(timelineAction(key('b'))).toEqual({ type: 'tool', tool: 'blade' });
    expect(timelineAction(key('v'))).toEqual({ type: 'tool', tool: 'select' });
    expect(timelineAction(key('c', true))).toEqual({ type: 'copy' });
    expect(timelineAction(key('v', true))).toEqual({ type: 'paste' });
  });
});
