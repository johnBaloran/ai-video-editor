/** Carries out a timeline right-click menu choice. */
import { toFrames } from '../../../../shared/brand';
import type { ColourParams } from '../../../../shared/colour/grade';
import { displaySize } from '../../../../shared/model/media';
import { NEUTRAL_AUDIO } from '../../../../shared/model/timeline';
import type { Clip, SequenceTimeline, Track } from '../../../../shared/model/timeline';
import { fillTransform } from '../../../../shared/timeline/transform';
import { nominalFps } from '../../../../shared/time';
import {
  call,
  getState,
  inform,
  setSelection,
  updateBrowser,
  updateTimelineView,
} from '../../state/store';
import { libraryLookup, slipCommand } from './edits';
import { hasCopiedClips, runTimelineAction, sendTimelineCommand } from './run-action';
import { addTextAtPlayhead } from './text-actions';
import { targets, trackOf } from './timeline-menus';
import type { TimelineMenuAction, TimelineMenuContext } from './timeline-menus';

/** The grade "Copy grade" took, for "Paste grade" (UI state, like the clip clipboard). */
let copiedGrade: ColourParams | null = null;

export function menuContext(sequence: SequenceTimeline): TimelineMenuContext {
  const state = getState();
  return {
    sequence,
    selection: state.timelineView.selection,
    playhead: state.timelineView.playhead,
    media: new Map(state.library.media.map((media) => [media.id, media])),
    gradeCopied: copiedGrade !== null,
    clipsCopied: hasCopiedClips(),
    soloTrackId: state.timelineView.soloTrackId,
  };
}

/** Moves a song so the beat nearest the playhead plays first (at the clip's start). */
async function startSongHere(
  sequence: SequenceTimeline,
  clip: Clip,
  playhead: number,
): Promise<void> {
  const facts = libraryLookup(getState().library.media)(clip.mediaId);
  if (facts === undefined) {
    return;
  }
  const rate = sequence.sequence.frameRate;
  const sourceSeconds = (clip.sourceIn * facts.rate.den) / facts.rate.num;
  const atSeconds = sourceSeconds + ((playhead - clip.start) * rate.den) / rate.num;
  const rhythm = await call('media:rhythm', { mediaId: clip.mediaId });
  const beats = rhythm.ok && rhythm.value !== null ? rhythm.value.beatsUs : [];
  const nearest = beats.reduce<number | null>(
    (best, us) =>
      best === null || Math.abs(us / 1e6 - atSeconds) < Math.abs(best - atSeconds)
        ? us / 1e6
        : best,
    null,
  );
  const target = nearest ?? atSeconds;
  const delta = Math.round(((target - sourceSeconds) * rate.num) / rate.den);
  if (delta === 0) {
    return;
  }
  sendTimelineCommand(slipCommand(sequence, clip.id, delta));
  updateTimelineView({ playhead: clip.start });
  if (nearest === null) {
    inform('No beats measured for this song, so it starts exactly at the playhead.');
  }
}

export function runTimelineMenuAction(
  action: TimelineMenuAction,
  sequence: SequenceTimeline,
  clip: Clip | null,
  track: Track | null,
  fit: () => void,
): void {
  const context = menuContext(sequence);
  const clips = targets(context);
  const sequenceId = sequence.sequence.id;
  const ids = clips.map((target) => target.id);
  const videoIds = clips
    .filter((target) => trackOf(sequence, target)?.kind === 'video')
    .map((target) => target.id);
  const audioClips = clips.filter((target) => trackOf(sequence, target)?.kind === 'audio');
  switch (action.type) {
    case 'run':
      runTimelineAction(action.action, fit);
      return;
    case 'link':
      sendTimelineCommand({
        type: 'timeline.setLink',
        sequenceId,
        clipIds: ids,
        linkId: action.link ? crypto.randomUUID() : null,
      });
      return;
    case 'speed':
      sendTimelineCommand({
        type: 'clip.speed',
        sequenceId,
        clipIds: ids,
        speed:
          action.speed === 1
            ? null
            : { ease: 'linear', keys: [{ frame: toFrames(0), speed: action.speed }] },
        keepSource: true,
      });
      return;
    case 'frame': {
      if (!action.fill) {
        sendTimelineCommand({
          type: 'clip.transform',
          sequenceId,
          clipIds: videoIds,
          transform: null,
        });
        return;
      }
      // Fill depends on each picture's shape, so clips are grouped by the transform they need.
      const frame = { width: sequence.sequence.width, height: sequence.sequence.height };
      const groups = new Map<
        string,
        { transform: ReturnType<typeof fillTransform>; ids: string[] }
      >();
      for (const id of videoIds) {
        const target = clips.find((candidate) => candidate.id === id);
        const video =
          target === undefined ? null : (context.media.get(target.mediaId)?.info.video ?? null);
        if (video !== null) {
          const transform = fillTransform(displaySize(video), frame);
          const key = JSON.stringify(transform);
          groups.set(key, { transform, ids: [...(groups.get(key)?.ids ?? []), id] });
        }
      }
      for (const group of groups.values()) {
        sendTimelineCommand({
          type: 'clip.transform',
          sequenceId,
          clipIds: group.ids,
          transform: group.transform,
        });
      }
      return;
    }
    case 'copyGrade':
      copiedGrade = clip?.colour ?? null;
      return;
    case 'pasteGrade':
      if (copiedGrade !== null && videoIds.length > 0) {
        sendTimelineCommand({
          type: 'clip.colour',
          sequenceId,
          clipIds: videoIds,
          colour: copiedGrade,
        });
      }
      return;
    case 'reveal': {
      const media = clip === null ? undefined : context.media.get(clip.mediaId);
      if (media !== undefined) {
        updateBrowser({
          search: '',
          scope: media.role === 'reference' ? { kind: 'references' } : { kind: 'all' },
        });
        setSelection([media.id]);
      }
      return;
    }
    case 'fade': {
      const second = nominalFps(sequence.sequence.frameRate);
      for (const target of audioClips) {
        const mix = target.audio ?? NEUTRAL_AUDIO;
        const length = action.on
          ? Math.max(1, Math.min(second, Math.floor(target.duration / 2)))
          : 0;
        sendTimelineCommand({
          type: 'clip.audio',
          sequenceId,
          clipIds: [target.id],
          audio:
            action.edge === 'in'
              ? { ...mix, fadeIn: toFrames(length) }
              : { ...mix, fadeOut: toFrames(length) },
        });
      }
      return;
    }
    case 'volume':
      for (const target of audioClips) {
        sendTimelineCommand({
          type: 'clip.audio',
          sequenceId,
          clipIds: [target.id],
          audio: { ...(target.audio ?? NEUTRAL_AUDIO), gainDb: action.gainDb },
        });
      }
      return;
    case 'startSong':
      if (clip !== null) {
        void startSongHere(sequence, clip, context.playhead);
      }
      return;
    case 'addTitle':
      addTextAtPlayhead(sequence, context.playhead);
      return;
    case 'track':
      if (track !== null) {
        sendTimelineCommand({
          type: 'track.update',
          sequenceId,
          trackId: track.id,
          ...action.change,
        });
      }
      return;
    case 'solo':
      if (track !== null) {
        updateTimelineView({ soloTrackId: context.soloTrackId === track.id ? null : track.id });
      }
      return;
  }
}
