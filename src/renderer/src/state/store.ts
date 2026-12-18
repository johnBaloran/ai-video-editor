/**
 * Renderer state: a read-only mirror of the main-process project and library, plus UI-only state
 * (selection, browser filters, notices). Uses React's useSyncExternalStore.
 */
import { useSyncExternalStore } from 'react';

import type { ColourParams } from '../../../shared/colour/grade';
import type { AppError } from '../../../shared/errors';
import type { InvokeChannel, InvokeRequest, InvokeResponse } from '../../../shared/ipc';
import type { ImportReport, JobSummary } from '../../../shared/jobs';
import type { LibrarySnapshot } from '../../../shared/model/media';
import type { ProjectSnapshot } from '../../../shared/model/project';
import type { StoredRecipe } from '../../../shared/model/recipe';
import type { SequenceTimeline, TimelineSnapshot, Transform } from '../../../shared/model/timeline';
import type { Result } from '../../../shared/result';
import { DEFAULT_BROWSER_STATE } from '../features/media-browser/filter';
import type { BrowserState } from '../features/media-browser/filter';
import type { SourceMarks } from '../features/timeline/edits';

export interface Notice {
  readonly id: number;
  readonly tone: 'error' | 'info';
  readonly message: string;
}

/** Timeline UI state (not part of the project; resets when the project changes). */
export interface TimelineView {
  /** Selected clip ids (linked partners are implied, not listed). */
  readonly selection: readonly string[];
  /** Playhead, in sequence frames. */
  readonly playhead: number;
  /** Zoom, in pixels per frame. */
  readonly pxPerFrame: number;
  readonly snapping: boolean;
  /** The timeline is playing in the viewer. */
  readonly playing: boolean;
  /** The marker selected on the ruler (edited in the Inspector). */
  readonly selectedMarkerId: string | null;
  /** Select (click selects, drag moves) or blade (click cuts the clip there). */
  readonly tool: 'select' | 'blade';
  /** The audio track heard on its own while previewing (null: all unmuted tracks). */
  readonly soloTrackId: string | null;
}

const DEFAULT_TIMELINE_VIEW: TimelineView = {
  selection: [],
  playhead: 0,
  pxPerFrame: 2,
  snapping: true,
  playing: false,
  selectedMarkerId: null,
  tool: 'select',
  soloTrackId: null,
};

export type ViewerMode = 'source' | 'timeline' | 'compare';

/** One frame of a clip's media, for the two-up trim view. */
export interface TrimFrame {
  readonly mediaId: string;
  readonly seconds: number;
  readonly label: string;
}

export interface AppState {
  /** False until the initial project:getCurrent call returns. */
  readonly ready: boolean;
  readonly project: ProjectSnapshot | null;
  readonly library: LibrarySnapshot;
  /** Read-only mirror of every sequence (main process is the source of truth). */
  readonly timeline: TimelineSnapshot;
  readonly jobs: readonly JobSummary[];
  readonly notices: readonly Notice[];
  /** Selected media ids, in selection order. */
  readonly selection: readonly string[];
  /** The item loaded in the source viewer. */
  readonly viewerMediaId: string | null;
  /** A frame the Source viewer should jump to (a new object each time it's asked). */
  readonly sourceSeek: { readonly mediaId: string; readonly frame: number } | null;
  /** What the viewer shows: a media item (source) or the sequence (timeline). */
  readonly viewerMode: ViewerMode;
  /** In/out marks per media item (UI state; not saved in the project). */
  readonly sourceMarks: Readonly<Record<string, SourceMarks>>;
  /** Which selection the Inspector shows: media in the browser, or clips in the timeline. */
  readonly inspectorTarget: 'media' | 'clips' | 'marker';
  readonly browser: BrowserState;
  readonly timelineView: TimelineView;
  /** The sequence shown in the timeline (null: the first one). */
  readonly activeSequenceId: string | null;
  /** An assistant proposal being previewed: shown in place of its sequence, not saved. */
  readonly assistantPreview: {
    readonly proposalId: string;
    readonly sequence: SequenceTimeline;
  } | null;
  /** The project's recipes, mirrored from main. */
  readonly recipes: readonly StoredRecipe[];
  /** A transform being adjusted (slider or viewer drag), shown live before it's committed. */
  readonly transformPreview: { readonly clipId: string; readonly transform: Transform } | null;
  /** A grade being adjusted, shown live before it's committed. */
  readonly colourPreview: { readonly clipId: string; readonly colour: ColourParams } | null;
  /** While rolling or slipping: the two frames to show side by side (null otherwise). */
  readonly trimFrames: {
    readonly left: TrimFrame;
    readonly right: TrimFrame;
  } | null;
  /** An opacity being adjusted, shown live before it's committed. */
  readonly opacityPreview: { readonly clipId: string; readonly opacity: number } | null;
  /** Recipe dialogs: the library, or one recipe open in the editor. */
  /** The export dialog is open. */
  readonly exportOpen: boolean;
  readonly settingsOpen: boolean;
  readonly recipeDialog:
    { readonly kind: 'library' } | { readonly kind: 'editor'; readonly recipeId: string } | null;
}

const EMPTY_LIBRARY: LibrarySnapshot = { media: [], collections: [] };
const EMPTY_TIMELINE: TimelineSnapshot = { sequences: [] };

let state: AppState = {
  ready: false,
  project: null,
  library: EMPTY_LIBRARY,
  timeline: EMPTY_TIMELINE,
  jobs: [],
  notices: [],
  selection: [],
  viewerMediaId: null,
  sourceSeek: null,
  viewerMode: 'source',
  sourceMarks: {},
  inspectorTarget: 'media',
  browser: DEFAULT_BROWSER_STATE,
  timelineView: DEFAULT_TIMELINE_VIEW,
  activeSequenceId: null,
  assistantPreview: null,
  recipes: [],
  recipeDialog: null,
  exportOpen: false,
  settingsOpen: false,
  transformPreview: null,
  colourPreview: null,
  opacityPreview: null,
  trimFrames: null,
};
const listeners = new Set<() => void>();
let nextNoticeId = 1;

function setState(update: (previous: AppState) => AppState): void {
  state = update(state);
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getState(): AppState {
  return state;
}

export function useAppState<T>(select: (current: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

export function setProject(project: ProjectSnapshot | null): void {
  setState((previous) => {
    const switched = previous.project?.path !== project?.path;
    return {
      ...previous,
      ready: true,
      project,
      ...(switched
        ? {
            library: EMPTY_LIBRARY,
            timeline: EMPTY_TIMELINE,
            selection: [],
            viewerMediaId: null,
            sourceMarks: {},
            browser: DEFAULT_BROWSER_STATE,
            timelineView: DEFAULT_TIMELINE_VIEW,
            activeSequenceId: null,
            recipes: [],
            recipeDialog: null,
          }
        : {}),
    };
  });
}

export function setLibrary(library: LibrarySnapshot): void {
  setState((previous) => {
    const ids = new Set(library.media.map((item) => item.id));
    return {
      ...previous,
      library,
      selection: previous.selection.filter((id) => ids.has(id)),
      viewerMediaId:
        previous.viewerMediaId !== null && ids.has(previous.viewerMediaId)
          ? previous.viewerMediaId
          : null,
    };
  });
}

export function setTimeline(timeline: TimelineSnapshot): void {
  // A real change makes any preview out of date.
  setState((previous) => ({ ...previous, assistantPreview: null }));
  setState((previous) => {
    // Clips and text can be selected; anything else is gone.
    const ids = new Set(
      timeline.sequences.flatMap((sequence) => [
        ...sequence.clips.map((c) => c.id),
        ...sequence.texts.map((t) => t.id),
      ]),
    );
    const selection = previous.timelineView.selection.filter((id) => ids.has(id));
    return {
      ...previous,
      timeline,
      timelineView:
        selection.length === previous.timelineView.selection.length
          ? previous.timelineView
          : { ...previous.timelineView, selection },
    };
  });
}

/** The sequence the timeline shows: the chosen one, or the first if it's gone. */
export function activeSequence(state: AppState): SequenceTimeline | undefined {
  const { sequences } = state.timeline;
  const active = sequences.find((s) => s.sequence.id === state.activeSequenceId) ?? sequences[0];
  const preview = state.assistantPreview;
  return preview !== null && preview.sequence.sequence.id === active?.sequence.id
    ? preview.sequence
    : active;
}

/** Shows a proposal's outcome in place of its sequence (null stops previewing). */
export function setAssistantPreview(
  preview: { readonly proposalId: string; readonly sequence: SequenceTimeline } | null,
): void {
  setState((previous) => ({
    ...previous,
    assistantPreview: preview,
    activeSequenceId: preview === null ? previous.activeSequenceId : preview.sequence.sequence.id,
  }));
}

/** Switches the timeline to another sequence (playhead back to the start, nothing selected). */
export function setActiveSequence(sequenceId: string): void {
  setState((previous) => ({
    ...previous,
    activeSequenceId: sequenceId,
    timelineView: {
      ...previous.timelineView,
      selection: [],
      selectedMarkerId: null,
      playhead: 0,
      playing: false,
    },
  }));
}

export function updateTimelineView(update: Partial<TimelineView>): void {
  setState((previous) => ({
    ...previous,
    timelineView: { ...previous.timelineView, ...update },
    inspectorTarget:
      update.selectedMarkerId !== undefined && update.selectedMarkerId !== null
        ? 'marker'
        : update.selection !== undefined && update.selection.length > 0
          ? 'clips'
          : previous.inspectorTarget,
  }));
}

export function setTransformPreview(transformPreview: AppState['transformPreview']): void {
  setState((previous) => ({ ...previous, transformPreview }));
}

export function setColourPreview(colourPreview: AppState['colourPreview']): void {
  setState((previous) => ({ ...previous, colourPreview }));
}

export function setOpacityPreview(opacityPreview: AppState['opacityPreview']): void {
  setState((previous) => ({ ...previous, opacityPreview }));
}

export function setTrimFrames(trimFrames: AppState['trimFrames']): void {
  setState((previous) => ({ ...previous, trimFrames }));
}

export function setSettingsOpen(settingsOpen: boolean): void {
  setState((previous) => ({ ...previous, settingsOpen }));
}

export function setExportOpen(exportOpen: boolean): void {
  setState((previous) => ({ ...previous, exportOpen }));
}

export function setRecipes(recipes: readonly StoredRecipe[]): void {
  setState((previous) => ({ ...previous, recipes }));
}

export function setRecipeDialog(recipeDialog: AppState['recipeDialog']): void {
  setState((previous) => ({ ...previous, recipeDialog }));
}

export function setJobs(jobs: readonly JobSummary[]): void {
  setState((previous) => ({ ...previous, jobs }));
}

export function setSelection(selection: readonly string[]): void {
  setState((previous) => ({
    ...previous,
    selection,
    inspectorTarget: selection.length > 0 ? 'media' : previous.inspectorTarget,
  }));
}

export function setSourceMark(mediaId: string, which: 'in' | 'out', frame: number | null): void {
  setState((previous) => {
    const current = previous.sourceMarks[mediaId] ?? { in: null, out: null };
    return {
      ...previous,
      sourceMarks: { ...previous.sourceMarks, [mediaId]: { ...current, [which]: frame } },
    };
  });
}

/** Opens an item in the Source viewer at a frame (e.g. a shot found by analysis). */
export function showInSource(mediaId: string, frame: number): void {
  setViewerMedia(mediaId);
  setState((previous) => ({ ...previous, sourceSeek: { mediaId, frame } }));
}

/** Loads an item in the viewer (switching it to source mode and stopping timeline playback). */
export function setViewerMedia(mediaId: string | null): void {
  setState((previous) => ({
    ...previous,
    viewerMediaId: mediaId,
    viewerMode: mediaId === null ? previous.viewerMode : 'source',
    timelineView: { ...previous.timelineView, playing: false },
  }));
}

/**
 * Timeline actions (scrub, step, play) show the sequence: switch away from Source, but stay in
 * Compare, which shows the sequence too.
 */
export function showSequenceInViewer(): void {
  if (state.viewerMode === 'source') {
    setViewerMode('timeline');
  }
}

export function setViewerMode(viewerMode: ViewerMode): void {
  setState((previous) => ({
    ...previous,
    viewerMode,
    timelineView:
      viewerMode !== 'source'
        ? previous.timelineView
        : { ...previous.timelineView, playing: false },
  }));
}

export function updateBrowser(update: Partial<BrowserState>): void {
  setState((previous) => ({ ...previous, browser: { ...previous.browser, ...update } }));
}

const INFO_NOTICE_MS = 5_000;

function pushNotice(tone: Notice['tone'], message: string): void {
  const notice: Notice = { id: nextNoticeId++, tone, message };
  setState((previous) => ({ ...previous, notices: [...previous.notices, notice] }));
  // Errors stay until dismissed; confirmations fade on their own.
  if (tone === 'info') {
    window.setTimeout(() => {
      dismissNotice(notice.id);
    }, INFO_NOTICE_MS);
  }
}

export function notify(error: AppError): void {
  pushNotice('error', error.message);
}

export function inform(message: string): void {
  pushNotice('info', message);
}

export function dismissNotice(id: number): void {
  setState((previous) => ({
    ...previous,
    notices: previous.notices.filter((notice) => notice.id !== id),
  }));
}

/** Invokes a main-process channel and surfaces any error as a notice. */
export async function call<C extends InvokeChannel>(
  channel: C,
  request: InvokeRequest<C>,
): Promise<Result<InvokeResponse<C>>> {
  const result = await window.api.invoke(channel, request);
  if (!result.ok) {
    notify(result.error);
  }
  return result;
}

export function describeImport(report: ImportReport): string {
  const parts = [`Imported ${String(report.imported)} item${report.imported === 1 ? '' : 's'}`];
  if (report.duplicates.length > 0) {
    parts.push(`${String(report.duplicates.length)} already in the project`);
  }
  if (report.unsupported.length > 0) {
    parts.push(`${String(report.unsupported.length)} unsupported file(s) skipped`);
  }
  if (report.failed.length > 0) {
    const first = report.failed[0];
    parts.push(
      `${String(report.failed.length)} failed${first === undefined ? '' : ` (${first.error})`}`,
    );
  }
  return `${parts.join(' · ')}.`;
}

/** Connects the mirror to main. Call once at startup; returns a cleanup function. */
export function connectMirror(): () => void {
  const unsubscribers = [
    window.api.on('project:changed', (project) => {
      setProject(project);
    }),
    window.api.on('project:moved', ({ folder }) => {
      pushNotice(
        'error',
        `The project folder “${folder}” was moved or renamed while it was open, so it was closed. Open it again from its new place (File › Open Project…).`,
      );
    }),
    window.api.on('library:changed', setLibrary),
    window.api.on('timeline:changed', setTimeline),
    window.api.on('recipes:changed', setRecipes),
    window.api.on('jobs:changed', setJobs),
    window.api.on('media:importFinished', (report) => {
      (report.failed.length > 0 ? pushNotice.bind(null, 'error') : inform)(describeImport(report));
    }),
  ];
  void call('project:getCurrent', {}).then(async (result) => {
    setProject(result.ok ? result.value : null);
    if (result.ok && result.value !== null) {
      const library = await call('library:get', {});
      if (library.ok) {
        setLibrary(library.value);
      }
      const timeline = await call('timeline:get', {});
      if (timeline.ok) {
        setTimeline(timeline.value);
      }
      const recipes = await call('recipes:list', {});
      if (recipes.ok) {
        setRecipes(recipes.value);
      }
    }
  });
  return () => {
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
  };
}
