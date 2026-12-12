/**
 * Carries out timeline actions (keyboard shortcuts and toolbar buttons) against the current
 * mirror. Every change to the project goes through an edit command; playhead, selection, zoom
 * and snapping are UI state.
 */
import { matchSlots } from '../../../../shared/analysis/slot-match';
import type { Footage } from '../../../../shared/analysis/slot-match';
import type { MediaItem } from '../../../../shared/model/media';
import type { Marker } from '../../../../shared/model/timeline';
import type { Rational } from '../../../../shared/time';
import { loadAnalysis } from '../inspector/analysis-data';
import { toFrames } from '../../../../shared/brand';
import type { UserEditCommand } from '../../../../shared/commands/edit-command';
import type { TimelineCommand } from '../../../../shared/commands/timeline-commands';
import type { SequenceTimeline } from '../../../../shared/model/timeline';
import { sequenceDuration } from '../../../../shared/timeline/invariants';
import { convertFrames, nominalFps } from '../../../../shared/time';
import { applyEdit } from '../../state/actions';
import {
  activeSequence,
  getState,
  inform,
  showSequenceInViewer,
  updateTimelineView,
} from '../../state/store';
import type { AppState } from '../../state/store';
import {
  clipsAt,
  dropCommand,
  editPoints,
  emptySlots,
  fillCommand,
  placeCommand,
  freshIds,
  libraryLookup,
  moveCommand,
  sourceRange,
  splitCommand,
  withLinked,
  rollCommand,
  slipCommand,
} from './edits';
import { clampZoom } from './geometry';
import type { TimelineAction } from './keymap';

/** Sends a timeline command from the UI (errors appear as notices). */
export function sendTimelineCommand(command: TimelineCommand): void {
  if (getState().assistantPreview !== null) {
    inform('Stop the preview to edit — the timeline is showing a proposal.');
    return;
  }
  // The renderer only builds user commands; restore never comes from here.
  if (command.type !== 'timeline.restore') {
    const user: UserEditCommand = command;
    void applyEdit(user);
  }
}

/** Split targets: the selected clips (and their links), else everything under the playhead. */
export function splitAtPlayhead(
  sequence: SequenceTimeline,
  state: AppState,
): TimelineCommand | null {
  const { selection, playhead } = state.timelineView;
  const selected = withLinked(sequence.clips, selection);
  const targets =
    selected.size > 0 ? [...selected] : clipsAt(sequence, playhead).map((clip) => clip.id);
  return splitCommand(sequence, targets, playhead);
}

function seek(frame: number, limit: number): void {
  showSequenceInViewer();
  updateTimelineView({ playing: false, playhead: Math.min(Math.max(0, frame), limit) });
}

/** Inserts or overwrites the source viewer's item (its marked range) at the playhead on V1/A1. */
function placeSource(
  sequence: SequenceTimeline,
  state: AppState,
  mode: 'insert' | 'overwrite',
): void {
  const item = state.library.media.find((candidate) => candidate.id === state.viewerMediaId);
  const projectRate = state.project?.settings.frameRate;
  if (item === undefined || projectRate === undefined) {
    inform('Open a clip in the Source viewer first (double-click it in Media).');
    return;
  }
  if (item.role === 'reference') {
    inform("That's a reference — it's for viewing and comparing, and can't go on the timeline.");
    return;
  }
  const lookup = libraryLookup(state.library.media);
  const marks = state.sourceMarks[item.id];
  const at = state.timelineView.playhead;
  const command = dropCommand(
    sequence,
    [item],
    at,
    undefined,
    mode,
    lookup,
    freshIds(16),
    (it, facts) => sourceRange(it, facts, marks, projectRate),
  );
  const facts = lookup(item.id);
  if (command === null || facts === undefined) {
    return;
  }
  sendTimelineCommand(command);
  const placed = command.items[0];
  if (placed !== undefined) {
    // Like other editors, the playhead moves to the end of what was placed.
    const length = convertFrames(
      toFrames(placed.sourceOut - placed.sourceIn),
      facts.rate,
      sequence.sequence.frameRate,
      'floor',
    );
    updateTimelineView({ playhead: at + length });
  }
}

/**
 * A point marker at the playhead, or a range marker spanning the selected clips (one second at
 * the playhead when nothing is selected). The new marker is selected for editing.
 */
function addMarker(sequence: SequenceTimeline, state: AppState, range: boolean): void {
  const { selection, playhead } = state.timelineView;
  const selected = withLinked(sequence.clips, selection);
  const clips = sequence.clips.filter((clip) => selected.has(clip.id));
  let start = playhead;
  let length = 0;
  if (range) {
    if (clips.length > 0) {
      start = Math.min(...clips.map((clip) => clip.start));
      length = Math.max(...clips.map((clip) => clip.start + clip.duration)) - start;
    } else {
      length = nominalFps(sequence.sequence.frameRate);
    }
  }
  const markerId = crypto.randomUUID();
  sendTimelineCommand({
    type: 'marker.add',
    sequenceId: sequence.sequence.id,
    markerId,
    start: toFrames(start),
    duration: toFrames(length),
    note: '',
    colour: range ? 'sky' : 'amber',
  });
  updateTimelineView({ selectedMarkerId: markerId });
}

/**
 * Fills the empty slots (range markers) on V1 in order: with the clips selected in the media
 * browser, in selection order, or else with your favourites (oldest recording first).
 */
function fillSlots(sequence: SequenceTimeline, state: AppState): void {
  const v1 = sequence.tracks.find((t) => t.kind === 'video' && t.index === 0);
  const projectRate = state.project?.settings.frameRate;
  if (v1 === undefined || projectRate === undefined) {
    return;
  }
  const slots = emptySlots(sequence, v1.id);
  if (slots.length === 0) {
    inform('No empty slots: every marked range on V1 already has a clip.');
    return;
  }
  const byId = new Map(state.library.media.map((item) => [item.id, item]));
  const selected = state.selection.flatMap((id) => {
    const item = byId.get(id);
    return item === undefined ? [] : [item];
  });
  // Nothing picked by hand: choose by content from analysed footage, when there is some.
  const analysed = state.library.media.filter(
    (item) =>
      item.role === 'footage' &&
      item.status === 'online' &&
      item.info.video !== null &&
      item.derived.shots?.status === 'ready',
  );
  if (selected.length === 0 && analysed.length > 0) {
    void fillByContent(sequence, state, slots, analysed, v1.id, projectRate);
    return;
  }
  const items =
    selected.length > 0
      ? selected
      : state.library.media
          .filter((item) => item.favourite && item.role === 'footage')
          .sort((a, b) =>
            (a.recordedAt ?? a.importedAt).localeCompare(b.recordedAt ?? b.importedAt),
          );
  const command = fillCommand(
    sequence,
    slots,
    items,
    v1.id,
    libraryLookup(state.library.media),
    (id) => state.sourceMarks[id],
    projectRate,
  );
  if (command === null) {
    inform(
      'Select clips in Media (or mark favourites) to fill the slots with — or analyse your shots to fill them by content.',
    );
    return;
  }
  sendTimelineCommand(command);
  if (command.placements.length < slots.length) {
    inform(
      `Filled ${String(command.placements.length)} of ${String(slots.length)} slots — select more clips to fill the rest.`,
    );
  }
}

/** Fills empty slots with the analysed shots that best match each slot (see slot-match.ts). */
async function fillByContent(
  sequence: SequenceTimeline,
  state: AppState,
  slots: readonly Marker[],
  analysed: readonly MediaItem[],
  trackId: string,
  projectRate: Rational,
): Promise<void> {
  const footage = (
    await Promise.all(
      analysed.map(async (item): Promise<Footage | null> => {
        const version = item.derived.shots?.version;
        const analysis = version === undefined ? null : await loadAnalysis(item.id, version);
        if (analysis === null) {
          return null;
        }
        const notes = await window.api.invoke('footage:notes', {
          mediaId: item.id,
          source: 'description',
        });
        const tags = item.tags.join(' ');
        const words = new Map(analysis.shots.map((shot) => [shot.from, tags]));
        for (const note of notes.ok ? notes.value : []) {
          words.set(note.from, `${words.get(note.from) ?? ''} ${note.text}`);
        }
        return { mediaId: item.id, favourite: item.favourite, analysis, words };
      }),
    )
  ).flatMap((clip) => (clip === null ? [] : [clip]));
  const matches = matchSlots(slots, footage, sequence.sequence.frameRate);
  const byId = new Map(analysed.map((item) => [item.id, item]));
  const command = placeCommand(
    sequence,
    matches.map((match, index) => {
      const slot = slots[index];
      const item = match === null ? undefined : byId.get(match.mediaId);
      return match === null || slot === undefined || item === undefined
        ? null
        : { slot, item, startAt: match.sourceIn };
    }),
    trackId,
    libraryLookup(state.library.media),
    (id) => state.sourceMarks[id],
    projectRate,
  );
  if (command === null) {
    inform('None of your analysed shots fit these slots — analyse more clips, or select some.');
    return;
  }
  sendTimelineCommand(command);
  const example = matches.findIndex((match) => match !== null && match.reasons.length > 0);
  const why =
    example === -1
      ? ''
      : ` — slot ${String(example + 1)}: ${matches[example]?.reasons.join(', ') ?? ''}`;
  inform(
    `Filled ${String(command.placements.length)} of ${String(slots.length)} slots by content${why}.`,
  );
}

export function runTimelineAction(action: TimelineAction, fit: () => void): void {
  const state = getState();
  const sequence = activeSequence(state);
  if (sequence === undefined) {
    return;
  }
  const view = state.timelineView;
  const duration = sequenceDuration(sequence);
  const lastFrame = Math.max(0, duration - 1);
  switch (action.type) {
    case 'playPause':
    case 'play': {
      if (duration === 0 || (action.type === 'play' && view.playing)) {
        return;
      }
      showSequenceInViewer();
      if (view.playing) {
        updateTimelineView({ playing: false });
      } else {
        updateTimelineView({
          playing: true,
          playhead: view.playhead >= lastFrame ? 0 : view.playhead,
        });
      }
      return;
    }
    case 'pause':
      updateTimelineView({ playing: false });
      return;
    case 'step':
      seek(view.playhead + action.frames, lastFrame);
      return;
    case 'toStart':
      seek(0, lastFrame);
      return;
    case 'toEnd':
      seek(lastFrame, lastFrame);
      return;
    case 'previousEdit': {
      const before = editPoints(sequence).filter((point) => point < view.playhead);
      seek(before.at(-1) ?? 0, duration);
      return;
    }
    case 'nextEdit': {
      const after = editPoints(sequence).find((point) => point > view.playhead);
      seek(after ?? duration, duration);
      return;
    }
    case 'split': {
      const command = splitAtPlayhead(sequence, state);
      if (command !== null) {
        sendTimelineCommand(command);
      }
      return;
    }
    case 'delete':
      if (view.selection.length === 0 && view.selectedMarkerId !== null) {
        sendTimelineCommand({
          type: 'marker.remove',
          sequenceId: sequence.sequence.id,
          markerIds: [view.selectedMarkerId],
        });
        updateTimelineView({ selectedMarkerId: null });
        return;
      }
      {
        // Selected text goes with text.remove; the rest are clips.
        const textIds = view.selection.filter((id) =>
          sequence.texts.some((text) => text.id === id),
        );
        if (textIds.length > 0) {
          sendTimelineCommand({ type: 'text.remove', sequenceId: sequence.sequence.id, textIds });
          updateTimelineView({ selection: [] });
          return;
        }
      }
      if (view.selection.length > 0) {
        sendTimelineCommand({
          type: 'timeline.delete',
          sequenceId: sequence.sequence.id,
          clipIds: view.selection,
          ripple: action.ripple,
        });
      }
      return;
    case 'nudge':
      if (view.selection.length > 0) {
        sendTimelineCommand(
          moveCommand(
            sequence,
            view.selection,
            action.frames,
            { video: 0, audio: 0 },
            freshIds(view.selection.length * 8 + 8),
          ),
        );
      }
      return;
    case 'roll': {
      // The cut at the playhead on the selected clip's track (or V1); the playhead follows it.
      const selected = sequence.clips.find((clip) => clip.id === view.selection[0]);
      const trackId =
        selected?.trackId ??
        sequence.tracks.find((track) => track.kind === 'video' && track.index === 0)?.id;
      const left = sequence.clips.find(
        (clip) => clip.trackId === trackId && clip.start + clip.duration === view.playhead,
      );
      if (left !== undefined) {
        void applyEdit(rollCommand(sequence, left.id, 'end', action.frames)).then((applied) => {
          if (applied) {
            updateTimelineView({ playhead: Math.max(0, view.playhead + action.frames) });
          }
        });
      }
      return;
    }
    case 'slip': {
      const [clipId] = view.selection;
      if (clipId !== undefined) {
        sendTimelineCommand(slipCommand(sequence, clipId, action.frames));
      }
      return;
    }
    case 'selectAll': {
      const unlocked = new Set(sequence.tracks.filter((t) => !t.locked).map((t) => t.id));
      updateTimelineView({
        selection: sequence.clips
          .filter((clip) => unlocked.has(clip.trackId))
          .map((clip) => clip.id),
      });
      return;
    }
    case 'deselect':
      updateTimelineView({ selection: [], selectedMarkerId: null });
      return;
    case 'addMarker':
      addMarker(sequence, state, action.range);
      return;
    case 'previousMarker': {
      const before = sequence.markers.map((m) => m.start).filter((f) => f < view.playhead);
      if (before.length > 0) {
        seek(Math.max(...before), duration);
      }
      return;
    }
    case 'nextMarker': {
      const after = sequence.markers.map((m) => m.start).filter((f) => f > view.playhead);
      if (after.length > 0) {
        seek(Math.min(...after), duration);
      }
      return;
    }
    case 'toggleSnapping':
      updateTimelineView({ snapping: !view.snapping });
      return;
    case 'zoom':
      updateTimelineView({ pxPerFrame: clampZoom(view.pxPerFrame * action.factor) });
      return;
    case 'fit':
      fit();
      return;
    case 'placeSource':
      placeSource(sequence, state, action.mode);
      return;
    case 'fillSlots':
      fillSlots(sequence, state);
      return;
  }
}
