/**
 * The timeline's right-click menus — for a clip (picture or sound), and for empty space or a
 * track header — as pure lists. Every item does what a shortcut, toolbar button or Inspector
 * control already does (see timeline-menu-actions.ts), through the same edit commands.
 */
import type { MediaItem } from '../../../../shared/model/media';
import { NEUTRAL_AUDIO } from '../../../../shared/model/timeline';
import type { Clip, SequenceTimeline, Track } from '../../../../shared/model/timeline';
import { item, SEPARATOR } from '../../lib/menu-entries';
import type { MenuEntry } from '../../lib/menu-entries';
import { withLinked } from './edits';
import type { TimelineAction } from './keymap';

export type TimelineMenuAction =
  /** Exactly what the shortcut does (split, copy, paste, delete, add marker). */
  | { readonly type: 'run'; readonly action: TimelineAction }
  | { readonly type: 'link'; readonly link: boolean }
  /** Constant speed (1 = normal) for the clip and its linked partners. */
  | { readonly type: 'speed'; readonly speed: number }
  | { readonly type: 'frame'; readonly fill: boolean }
  | { readonly type: 'copyGrade' }
  | { readonly type: 'pasteGrade' }
  | { readonly type: 'reveal' }
  | { readonly type: 'fade'; readonly edge: 'in' | 'out'; readonly on: boolean }
  | { readonly type: 'volume'; readonly gainDb: number }
  | { readonly type: 'startSong' }
  | { readonly type: 'addTitle' }
  | {
      readonly type: 'track';
      readonly change: {
        readonly muted?: boolean;
        readonly locked?: boolean;
        readonly hidden?: boolean;
      };
    }
  | { readonly type: 'solo' };

export interface TimelineMenuContext {
  readonly sequence: SequenceTimeline;
  /** Selected clips (the right-clicked clip is always among them). */
  readonly selection: readonly string[];
  readonly playhead: number;
  readonly media: ReadonlyMap<string, MediaItem>;
  readonly gradeCopied: boolean;
  readonly clipsCopied: boolean;
  readonly soloTrackId: string | null;
}

export const SPEEDS = [0.25, 0.5, 1, 2, 4] as const;
export const VOLUMES = [6, 3, 0, -3, -6, -12, -20] as const;

function percent(speed: number): string {
  return speed === 1 ? 'Normal (100%)' : `${String(speed * 100)}%`;
}

function decibels(gain: number): string {
  return gain === 0 ? '0 dB (as recorded)' : `${gain > 0 ? '+' : '−'}${String(Math.abs(gain))} dB`;
}

/** The clips a menu acts on: the selection and everything linked to it. */
export function targets(context: TimelineMenuContext): Clip[] {
  const group = withLinked(context.sequence.clips, context.selection);
  return context.sequence.clips.filter((clip) => group.has(clip.id));
}

export function trackOf(sequence: SequenceTimeline, clip: Clip): Track | undefined {
  return sequence.tracks.find((track) => track.id === clip.trackId);
}

function constantSpeed(clip: Clip): number | null {
  const [first] = clip.speed?.keys ?? [];
  return clip.speed === undefined ? 1 : clip.speed.keys.length === 1 ? (first?.speed ?? 1) : null;
}

export function clipMenu(
  context: TimelineMenuContext,
  clip: Clip,
): MenuEntry<TimelineMenuAction>[] {
  const { sequence, playhead } = context;
  const track = trackOf(sequence, clip);
  const kind = track?.kind ?? 'video';
  const clips = targets(context);
  const locked = clips.some((target) => trackOf(sequence, target)?.locked === true)
    ? 'The track is locked'
    : null;
  const spans = clips.some(
    (target) => target.start < playhead && target.start + target.duration > playhead,
  );
  const linked = clips.some((target) => target.linkId !== null);
  const linkable = clips.length > 1 ? null : 'Select a picture clip and a sound clip to link them';
  const run = (action: TimelineAction): TimelineMenuAction => ({ type: 'run', action });
  const editing: MenuEntry<TimelineMenuAction>[] = [
    item('Split at playhead', run({ type: 'split' }), {
      shortcut: 'CmdOrCtrl+K',
      disabled: locked ?? (spans ? null : 'Move the playhead over the clip to split it there'),
    }),
    item('Copy', run({ type: 'copy' }), { shortcut: 'CmdOrCtrl+C' }),
    item('Delete', run({ type: 'delete', ripple: false }), {
      shortcut: 'Backspace',
      disabled: locked,
    }),
    item('Ripple delete', run({ type: 'delete', ripple: true }), {
      shortcut: 'Shift+Backspace',
      disabled: locked,
    }),
    SEPARATOR,
  ];
  const marker = item('Add marker', run({ type: 'addMarker', range: false }), { shortcut: 'M' });
  const reveal = item('Show in media browser', { type: 'reveal' } as const, {
    disabled: context.media.has(clip.mediaId) ? null : 'Its media is no longer in the project',
  });

  if (kind === 'audio') {
    const mix = clip.audio ?? NEUTRAL_AUDIO;
    const music = context.media.get(clip.mediaId)?.info.video === null;
    return [
      ...editing,
      ...(linked
        ? [
            item('Unlink from picture', { type: 'link', link: false } as const, {
              disabled: locked,
            }),
          ]
        : []),
      item('Fade in (1 s)', { type: 'fade', edge: 'in', on: mix.fadeIn === 0 } as const, {
        checked: mix.fadeIn > 0,
        disabled: locked,
      }),
      item('Fade out (1 s)', { type: 'fade', edge: 'out', on: mix.fadeOut === 0 } as const, {
        checked: mix.fadeOut > 0,
        disabled: locked,
      }),
      locked === null
        ? {
            kind: 'submenu',
            label: 'Volume',
            items: VOLUMES.map((gainDb) =>
              item(decibels(gainDb), { type: 'volume', gainDb } as const, {
                checked: mix.gainDb === gainDb,
              }),
            ),
          }
        : item('Volume', { type: 'volume', gainDb: 0 } as const, { disabled: locked }),
      ...(music
        ? [
            item('Start song here', { type: 'startSong' } as const, {
              disabled:
                locked ??
                (clip.start < playhead && clip.start + clip.duration > playhead
                  ? null
                  : 'Put the playhead on the part of the song that should play first'),
            }),
          ]
        : []),
      SEPARATOR,
      marker,
      reveal,
    ];
  }

  const speed = constantSpeed(clip);
  return [
    ...editing,
    linked
      ? item('Unlink audio', { type: 'link', link: false } as const, { disabled: locked })
      : item('Link', { type: 'link', link: true } as const, { disabled: locked ?? linkable }),
    locked === null
      ? {
          kind: 'submenu',
          label: 'Speed',
          items: SPEEDS.map((value) =>
            item(percent(value), { type: 'speed', speed: value } as const, {
              checked: speed === value,
            }),
          ),
        }
      : item('Speed', { type: 'speed', speed: 1 } as const, { disabled: locked }),
    item('Fit frame', { type: 'frame', fill: false } as const, { disabled: locked }),
    item('Fill frame', { type: 'frame', fill: true } as const, { disabled: locked }),
    SEPARATOR,
    marker,
    item('Copy grade', { type: 'copyGrade' } as const, {
      disabled: clip.colour === undefined ? 'This clip has no grade' : null,
    }),
    item('Paste grade', { type: 'pasteGrade' } as const, {
      disabled: locked ?? (context.gradeCopied ? null : 'Copy a clip’s grade first'),
    }),
    SEPARATOR,
    reveal,
  ];
}

/** Empty space on a track (or its header): paste, add, and the track's switches. */
export function trackMenu(
  context: TimelineMenuContext,
  track: Track | null,
): MenuEntry<TimelineMenuAction>[] {
  const entries: MenuEntry<TimelineMenuAction>[] = [
    item('Paste', { type: 'run', action: { type: 'paste' } } as const, {
      shortcut: 'CmdOrCtrl+V',
      disabled: context.clipsCopied ? null : 'Copy clips first (⌘C)',
    }),
    item('Add title', { type: 'addTitle' } as const),
    item('Add marker', { type: 'run', action: { type: 'addMarker', range: false } } as const, {
      shortcut: 'M',
    }),
  ];
  if (track === null) {
    return entries;
  }
  return [
    ...entries,
    SEPARATOR,
    track.kind === 'audio'
      ? item(track.muted ? 'Unmute track' : 'Mute track', {
          type: 'track',
          change: { muted: !track.muted },
        } as const)
      : item(track.hidden ? 'Show track' : 'Hide track', {
          type: 'track',
          change: { hidden: !track.hidden },
        } as const),
    ...(track.kind === 'audio'
      ? [
          item('Solo', { type: 'solo' } as const, {
            checked: context.soloTrackId === track.id,
          }),
        ]
      : []),
    item(track.locked ? 'Unlock track' : 'Lock track', {
      type: 'track',
      change: { locked: !track.locked },
    } as const),
  ];
}
