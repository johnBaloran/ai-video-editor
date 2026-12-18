import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  DragEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from 'react';

import { toFrames } from '../../../../shared/brand';
import type { TimelineCommand } from '../../../../shared/commands/timeline-commands';
import type { MediaItem } from '../../../../shared/model/media';
import type {
  Clip,
  Marker,
  SequenceTimeline,
  Track,
  TrackKind,
} from '../../../../shared/model/timeline';
import { sequenceDuration } from '../../../../shared/timeline/invariants';
import { formatTimecode } from '../../../../shared/time';
import { EmptyState } from '../../components/Panel';
import { applyEdit } from '../../state/actions';
import {
  activeSequence,
  getState,
  showSequenceInViewer,
  updateTimelineView,
  useAppState,
  setTrimFrames,
} from '../../state/store';
import { isTypingTarget } from '../../lib/hooks';
import { showMenu } from '../../lib/context-menu';
import { clipMenu, trackMenu } from './timeline-menus';
import { menuContext, runTimelineMenuAction } from './timeline-menu-actions';
import { keyInput, timelineAction } from './keymap';
import { runTimelineAction, sendTimelineCommand, splitAtPlayhead } from './run-action';
import type { TimelineView } from '../../state/store';
import { draggedMedia, endMediaDrag, isMediaDrag } from '../media-browser/drag';
import {
  dropCommand,
  freshIds,
  libraryLookup,
  moveCommand,
  emptySlots,
  fillCommand,
  preview,
  slotAt,
  sourceRange,
  trackOffset,
  trimCommand,
  withLinked,
  rollCommand,
  slipCommand,
  trimFramesFor,
  splitCommand,
} from './edits';
import {
  clampDelta,
  clampZoom,
  fitZoom,
  HEADER_WIDTH,
  laneAt,
  laneLayout,
  lanesHeight,
  RULER_HEIGHT,
  SNAP_PIXELS,
  snapDelta,
  snapTargets,
  visibleFrames,
  xToBoundary,
  xToFrame,
} from './geometry';
import { TimelineClip } from './TimelineClip';
import { TimelineText } from './TimelineText';
import type { ClipPart } from './TimelineClip';
import { TimelineRuler } from './TimelineRuler';
import { MARKER_CLASSES } from './marker-colours';
import { SequenceBar } from './SequenceBar';
import { TimelineToolbar } from './TimelineToolbar';
import { TrackHeader } from './TrackHeader';

/** Pixels the pointer must travel before a press on a clip becomes a drag. */
const DRAG_THRESHOLD = 3;

interface Gesture {
  readonly part: ClipPart;
  /** What the drag does: move or trim (the default), roll the cut, or slip the footage. */
  readonly mode: 'edit' | 'roll' | 'slip';
  readonly clip: Clip;
  readonly startX: number;
  readonly startY: number;
  readonly clipIds: readonly string[];
  readonly newIds: readonly string[];
  moved: boolean;
  command: TimelineCommand | null;
}

interface Pending {
  readonly command: TimelineCommand;
  readonly result: SequenceTimeline;
}

const send = sendTimelineCommand;

/** Marker starts and ends (snap targets), leaving out one marker being dragged. */
function markerPoints(sequence: SequenceTimeline, exclude: string | null): number[] {
  return sequence.markers
    .filter((marker) => marker.id !== exclude)
    .flatMap((marker) => [marker.start, marker.start + marker.duration]);
}

export function Timeline(): ReactElement {
  const sequence = useAppState(activeSequence);
  const media = useAppState((state) => state.library.media);
  const view = useAppState((state) => state.timelineView);
  if (sequence === undefined) {
    return <EmptyState title="No sequence" detail="Open or create a project to start editing." />;
  }
  return <TimelineEditor sequence={sequence} media={media} view={view} />;
}

function TimelineEditor({
  sequence,
  media,
  view,
}: {
  readonly sequence: SequenceTimeline;
  readonly media: readonly MediaItem[];
  readonly view: TimelineView;
}): ReactElement {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ left: 0, width: 800 });
  const [pending, setPending] = useState<Pending | null>(null);
  const [drop, setDrop] = useState<Pending | null>(null);
  const dropIds = useRef<readonly string[]>([]);
  const zoomAnchor = useRef<{ frame: number; offset: number } | null>(null);

  const lookup = useMemo(() => libraryLookup(media), [media]);
  const itemsById = useMemo(() => new Map(media.map((item) => [item.id, item])), [media]);
  const shown = pending?.result ?? drop?.result ?? sequence;
  const lanes = useMemo(() => laneLayout(shown.tracks), [shown.tracks]);
  const { pxPerFrame, playhead, snapping } = view;
  const rate = sequence.sequence.frameRate;
  const fps = rate.num / rate.den;
  const totalFrames = sequenceDuration(shown);
  const contentFrames = Math.max(
    totalFrames + Math.round(fps * 30),
    Math.ceil(scroll.width / pxPerFrame),
  );
  const contentWidth = Math.ceil(contentFrames * pxPerFrame);
  const window_ = visibleFrames(scroll.left, scroll.width, pxPerFrame);
  const selectedGroup = useMemo(
    () => withLinked(sequence.clips, view.selection),
    [sequence.clips, view.selection],
  );

  // Latest values for window-level pointer handlers (they outlive a render).
  const live = useRef({ sequence, lookup, view, lanes });
  useLayoutEffect(() => {
    live.current = { sequence, lookup, view, lanes };
  });

  // While playing, page the view along so the playhead stays visible.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!view.playing || element === null) {
      return;
    }
    const x = playhead * pxPerFrame;
    const visibleWidth = element.clientWidth - HEADER_WIDTH;
    if (x < element.scrollLeft || x > element.scrollLeft + visibleWidth - 20) {
      element.scrollLeft = Math.max(0, x - visibleWidth * 0.1);
    }
  }, [playhead, pxPerFrame, view.playing]);

  // Keep the frame under the pointer still while zooming.
  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    const element = scrollRef.current;
    if (anchor !== null && element !== null) {
      element.scrollLeft = anchor.frame * pxPerFrame - anchor.offset;
      zoomAnchor.current = null;
    }
  }, [pxPerFrame]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element === null) {
      return undefined;
    }
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      event.preventDefault();
      const current = live.current.view.pxPerFrame;
      const offset = event.clientX - element.getBoundingClientRect().left - HEADER_WIDTH;
      zoomAnchor.current = { frame: (element.scrollLeft + offset) / current, offset };
      updateTimelineView({ pxPerFrame: clampZoom(current * Math.exp(-event.deltaY * 0.01)) });
    };
    const observer = new ResizeObserver(() => {
      setScroll({ left: element.scrollLeft, width: element.clientWidth - HEADER_WIDTH });
    });
    element.addEventListener('wheel', onWheel, { passive: false });
    observer.observe(element);
    return () => {
      element.removeEventListener('wheel', onWheel);
      observer.disconnect();
    };
  }, []);

  const contentX = (clientX: number): number =>
    clientX - (lanesRef.current?.getBoundingClientRect().left ?? 0);
  const contentY = (clientY: number): number =>
    clientY - (lanesRef.current?.getBoundingClientRect().top ?? 0);

  function trackGesture(gesture: Gesture): void {
    const onMove = (event: PointerEvent): void => {
      const {
        sequence: current,
        lookup: currentLookup,
        view: currentView,
        lanes: currentLanes,
      } = live.current;
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      if (!gesture.moved && Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) {
        return;
      }
      gesture.moved = true;
      const zoom = currentView.pxPerFrame;
      const moving = withLinked(current.clips, gesture.clipIds);
      const targets = [
        ...snapTargets(current.clips, moving, currentView.playhead),
        ...markerPoints(current, null),
      ];
      const threshold = currentView.snapping ? SNAP_PIXELS / zoom : 0;
      let build: (delta: number) => TimelineCommand;
      let edges: number[];
      if (gesture.mode === 'roll' && gesture.part !== 'body') {
        const edge = gesture.part;
        edges = [
          edge === 'start' ? gesture.clip.start : gesture.clip.start + gesture.clip.duration,
        ];
        build = (delta) => rollCommand(current, gesture.clip.id, edge, delta);
      } else if (gesture.mode === 'slip') {
        // Grab the footage: dragging right shows earlier footage (it moves with the pointer).
        edges = [];
        build = (delta) => slipCommand(current, gesture.clip.id, 0 - delta);
      } else if (gesture.part === 'body') {
        const over = laneAt(currentLanes, contentY(event.clientY));
        const offset = trackOffset(current, gesture.clip.trackId, over?.track.id ?? null);
        edges = current.clips
          .filter((clip) => moving.has(clip.id))
          .flatMap((clip) => [clip.start, clip.start + clip.duration]);
        build = (delta) => moveCommand(current, gesture.clipIds, delta, offset, gesture.newIds);
      } else {
        const edge = gesture.part;
        const ripple = event.altKey;
        edges = [
          edge === 'start' ? gesture.clip.start : gesture.clip.start + gesture.clip.duration,
        ];
        build = (delta) => trimCommand(current, gesture.clip.id, edge, delta, ripple);
      }
      const raw = snapDelta(edges, Math.round(dx / zoom), targets, threshold);
      const delta = clampDelta(raw, (d) => preview(current, build(d), currentLookup) !== null);
      const command = build(delta);
      const result = preview(current, command, currentLookup);
      gesture.command = result === null ? null : command;
      setPending(result === null ? null : { command, result });
      setTrimFrames(
        result === null || gesture.mode === 'edit'
          ? null
          : trimFramesFor(result, command, currentLookup),
      );
    };
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setPending(null);
      setTrimFrames(null);
      if (gesture.moved && gesture.command !== null) {
        send(gesture.command);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  /** Blade: cut the clip at the frame clicked (snapping to the playhead); ⌥ cuts this track only. */
  const blade = (event: ReactPointerEvent, clip: Clip): void => {
    const track = sequence.tracks.find((candidate) => candidate.id === clip.trackId);
    if (track === undefined || track.locked) {
      return;
    }
    const raw = xToBoundary(contentX(event.clientX), pxPerFrame);
    const at = snapping && Math.abs(raw - playhead) <= SNAP_PIXELS / pxPerFrame ? playhead : raw;
    const alone = event.altKey;
    const command = splitCommand(sequence, [clip.id], at, !alone);
    if (command !== null) {
      send(command);
    }
  };

  /** Right-click: the menu acts on the selection when the clip is in it, else on the clip. */
  const openMenu = (clip: Clip | null, track: Track | null): void => {
    if (clip !== null && !selectedGroup.has(clip.id)) {
      updateTimelineView({ selection: [clip.id] });
    }
    const context = menuContext(sequence);
    void showMenu(clip === null ? trackMenu(context, track) : clipMenu(context, clip)).then(
      (action) => {
        const current = activeSequence(getState());
        if (action !== null && current !== undefined) {
          runTimelineMenuAction(action, current, clip, track, fit);
        }
      },
    );
  };
  const onClipContextMenu = (event: ReactMouseEvent, clip: Clip): void => {
    event.preventDefault();
    event.stopPropagation();
    openMenu(clip, sequence.tracks.find((track) => track.id === clip.trackId) ?? null);
  };

  const onClipPointerDown = (event: ReactPointerEvent, clip: Clip, part: ClipPart): void => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    if (view.tool === 'blade') {
      blade(event, clip);
      return;
    }
    // ⇧ on an edit point between two clips rolls the cut; ⌥ on a clip slips its footage.
    const cut = part === 'start' ? clip.start : clip.start + clip.duration;
    const butted =
      part !== 'body' &&
      sequence.clips.some(
        (other) =>
          other.trackId === clip.trackId &&
          other.id !== clip.id &&
          (part === 'start' ? other.start + other.duration === cut : other.start === cut),
      );
    const mode =
      part !== 'body' && event.shiftKey && butted
        ? 'roll'
        : part === 'body' && event.altKey
          ? 'slip'
          : 'edit';
    const additive = mode === 'edit' && (event.shiftKey || event.metaKey);
    let selection = view.selection;
    if (additive) {
      selection = selection.includes(clip.id)
        ? selection.filter((id) => id !== clip.id)
        : [...selection, clip.id];
    } else if (!selectedGroup.has(clip.id)) {
      selection = [clip.id];
    }
    updateTimelineView({ selection });
    const track = sequence.tracks.find((candidate) => candidate.id === clip.trackId);
    if (track === undefined || track.locked || (additive && part === 'body')) {
      return;
    }
    const clipIds =
      part === 'body' ? (selection.includes(clip.id) ? selection : [clip.id]) : [clip.id];
    trackGesture({
      part,
      mode,
      clip,
      startX: event.clientX,
      startY: event.clientY,
      clipIds,
      newIds: freshIds(clipIds.length * 8 + 8),
      moved: false,
      command: null,
    });
  };

  /** Selects a marker; dragging moves it (snapping to clips, the playhead and other markers). */
  const onMarkerPointerDown = (event: ReactPointerEvent<HTMLDivElement>, marker: Marker): void => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    updateTimelineView({ selectedMarkerId: marker.id, selection: [] });
    const startX = event.clientX;
    let moved = false;
    let command: TimelineCommand | null = null;
    const onMove = (move: PointerEvent): void => {
      const dx = move.clientX - startX;
      if (!moved && Math.abs(dx) < DRAG_THRESHOLD) {
        return;
      }
      moved = true;
      const { sequence: current, lookup: currentLookup, view: currentView } = live.current;
      const zoom = currentView.pxPerFrame;
      const targets = [
        ...snapTargets(current.clips, new Set(), currentView.playhead),
        ...markerPoints(current, marker.id),
      ];
      const delta = snapDelta(
        [marker.start, marker.start + marker.duration],
        Math.round(dx / zoom),
        targets,
        currentView.snapping ? SNAP_PIXELS / zoom : 0,
      );
      const next: TimelineCommand = {
        type: 'marker.update',
        sequenceId: current.sequence.id,
        markerId: marker.id,
        start: toFrames(Math.max(0, marker.start + delta)),
      };
      const result = preview(current, next, currentLookup);
      command = result === null ? null : next;
      setPending(result === null ? null : { command: next, result });
    };
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setPending(null);
      if (moved && command !== null) {
        send(command);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const onRulerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) {
      return;
    }
    // Scrubbing shows the sequence in the viewer and stops playback.
    showSequenceInViewer();
    updateTimelineView({ playing: false });
    const setFrom = (clientX: number): void => {
      updateTimelineView({ playhead: xToFrame(contentX(clientX), live.current.view.pxPerFrame) });
    };
    setFrom(event.clientX);
    const onMove = (move: PointerEvent): void => {
      setFrom(move.clientX);
    };
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const dropAt = (event: DragEvent): Pending | null => {
    const items = draggedMedia().flatMap((id) => {
      const item = itemsById.get(id);
      return item === undefined ? [] : [item];
    });
    if (dropIds.current.length === 0) {
      dropIds.current = freshIds(items.length * 8 + 8);
    }
    const over = laneAt(lanes, contentY(event.clientY));
    const raw = xToBoundary(contentX(event.clientX), pxPerFrame);
    const at = snapping
      ? Math.max(
          0,
          snapDelta(
            [0],
            raw,
            [...snapTargets(sequence.clips, new Set(), playhead), ...markerPoints(sequence, null)],
            SNAP_PIXELS / pxPerFrame,
          ),
        )
      : raw;
    const mode = event.metaKey ? 'insert' : 'overwrite';
    // Dropping one clip inside a recipe slot fills exactly that slot (picture only).
    const slot = event.metaKey ? undefined : slotAt(sequence, raw);
    const [single] = items;
    const singleFacts = single === undefined ? undefined : lookup(single.id);
    if (slot !== undefined && items.length === 1 && singleFacts?.hasVideo === true) {
      const videoTrack =
        over?.track.kind === 'video'
          ? over.track
          : sequence.tracks.find((t) => t.kind === 'video' && t.index === 0);
      const fill =
        videoTrack === undefined
          ? null
          : fillCommand(
              sequence,
              [slot],
              items,
              videoTrack.id,
              lookup,
              (id) => getState().sourceMarks[id],
              getState().project?.settings.frameRate ?? rate,
            );
      const filled = fill === null ? null : preview(sequence, fill, lookup);
      if (fill !== null && filled !== null) {
        return { command: fill, result: filled };
      }
    }
    const { sourceMarks, project } = getState();
    const projectRate = project?.settings.frameRate ?? rate;
    const command = dropCommand(
      sequence,
      items,
      at,
      over?.track,
      mode,
      lookup,
      dropIds.current,
      (item, facts) => sourceRange(item, facts, sourceMarks[item.id], projectRate),
    );
    if (command === null) {
      return null;
    }
    const result = preview(sequence, command, lookup);
    return result === null ? null : { command, result };
  };

  const split = splitAtPlayhead(sequence, getState());
  const v1 = sequence.tracks.find((t) => t.kind === 'video' && t.index === 0);
  const emptyV1Slots = v1 === undefined ? 0 : emptySlots(sequence, v1.id).length;
  const fit = (): void => {
    // Fit shows the whole sequence, so it also scrolls back to the start.
    zoomAnchor.current = { frame: 0, offset: 0 };
    const fitted = fitZoom(totalFrames, scroll.width);
    updateTimelineView({ pxPerFrame: fitted });
    if (fitted === pxPerFrame && scrollRef.current !== null) {
      scrollRef.current.scrollLeft = 0;
    }
  };
  const timecode = formatTimecode(toFrames(playhead), rate);

  const addTrack = (kind: TrackKind): void => {
    const count = sequence.tracks.filter((track) => track.kind === kind).length;
    void applyEdit({
      type: 'track.add',
      sequenceId: sequence.sequence.id,
      trackId: crypto.randomUUID(),
      kind,
      index: count,
      name: `${kind === 'video' ? 'V' : 'A'}${String(count + 1)}`,
    });
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col outline-none focus-visible:ring-1 focus-visible:ring-sky-700"
      data-testid="timeline"
      tabIndex={0}
      onKeyDown={(event) => {
        if (isTypingTarget(event.target)) {
          return;
        }
        const action = timelineAction(keyInput(event));
        if (action !== null) {
          event.preventDefault();
          runTimelineAction(action, fit);
        }
      }}
    >
      <TimelineToolbar
        leading={<SequenceBar active={sequence} />}
        timecode={timecode}
        canSplit={split !== null}
        hasSelection={view.selection.length > 0}
        snapping={snapping}
        tool={view.tool}
        onTool={(tool) => {
          updateTimelineView({ tool });
        }}
        onSplit={() => {
          if (split !== null) {
            send(split);
          }
        }}
        onDelete={(ripple) => {
          send({
            type: 'timeline.delete',
            sequenceId: sequence.sequence.id,
            clipIds: view.selection,
            ripple,
          });
        }}
        onToggleSnapping={() => {
          updateTimelineView({ snapping: !snapping });
        }}
        onZoom={(factor) => {
          updateTimelineView({ pxPerFrame: clampZoom(pxPerFrame * factor) });
        }}
        onFit={fit}
        onAddTrack={addTrack}
        hasEmptySlots={emptyV1Slots > 0}
        onFillSlots={() => {
          runTimelineAction({ type: 'fillSlots' }, fit);
        }}
      />
      <div
        ref={scrollRef}
        className="relative min-h-0 flex-1 overflow-auto"
        onScroll={(event) => {
          const { scrollLeft, clientWidth } = event.currentTarget;
          setScroll({ left: scrollLeft, width: clientWidth - HEADER_WIDTH });
        }}
      >
        <div className="relative" style={{ width: HEADER_WIDTH + contentWidth }}>
          {/* Ruler row: sticky to the top; its corner sticky to the left as well. */}
          <div className="sticky top-0 z-30 flex">
            <div
              className="sticky left-0 z-40 shrink-0 border-r border-b border-neutral-700 bg-neutral-900"
              style={{ width: HEADER_WIDTH, height: RULER_HEIGHT }}
            />
            <TimelineRuler
              width={contentWidth}
              pxPerFrame={pxPerFrame}
              rate={rate}
              from={window_.from}
              to={window_.to}
              onPointerDown={onRulerPointerDown}
              markers={shown.markers}
              selectedMarkerId={view.selectedMarkerId}
              onMarkerPointerDown={onMarkerPointerDown}
            />
          </div>
          <div className="flex">
            <div
              className="sticky left-0 z-20 shrink-0 border-r border-neutral-700"
              style={{ width: HEADER_WIDTH }}
            >
              {lanes.map((lane) => (
                <TrackHeader
                  key={lane.track.id}
                  track={lane.track}
                  height={lane.height}
                  soloed={view.soloTrackId === lane.track.id}
                  onSolo={() => {
                    updateTimelineView({
                      soloTrackId: view.soloTrackId === lane.track.id ? null : lane.track.id,
                    });
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    openMenu(null, lane.track);
                  }}
                  onUpdate={(changes) => {
                    send({
                      type: 'track.update',
                      sequenceId: sequence.sequence.id,
                      trackId: lane.track.id,
                      ...changes,
                    });
                  }}
                  onRemove={() => {
                    send({
                      type: 'track.remove',
                      sequenceId: sequence.sequence.id,
                      trackId: lane.track.id,
                    });
                  }}
                />
              ))}
            </div>
            <div
              ref={lanesRef}
              aria-label="Timeline tracks"
              className={`relative ${view.tool === 'blade' ? 'cursor-crosshair' : ''}`}
              style={{ width: contentWidth, height: lanesHeight(lanes) }}
              onPointerDown={(event) => {
                if (event.button === 0 && !event.shiftKey && !event.metaKey) {
                  updateTimelineView({ selection: [] });
                }
              }}
              onDragOver={(event) => {
                if (!isMediaDrag(event.dataTransfer)) {
                  return;
                }
                event.preventDefault();
                event.dataTransfer.dropEffect = 'copy';
                setDrop(dropAt(event));
              }}
              onDragLeave={(event) => {
                if (!(
                  event.relatedTarget instanceof Node &&
                  event.currentTarget.contains(event.relatedTarget)
                )) {
                  setDrop(null);
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                const result = dropAt(event);
                setDrop(null);
                dropIds.current = [];
                endMediaDrag();
                if (result !== null) {
                  send(result.command);
                }
              }}
            >
              {lanes.map((lane) => (
                <div
                  key={lane.track.id}
                  data-testid={`lane-${lane.track.name}`}
                  className={`absolute right-0 left-0 border-b border-neutral-800 ${lane.track.kind === 'video' ? 'bg-neutral-950/40' : 'bg-neutral-950/70'}`}
                  style={{ top: lane.top, height: lane.height }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    openMenu(null, lane.track);
                  }}
                >
                  {shown.clips
                    .filter(
                      (clip) =>
                        clip.trackId === lane.track.id &&
                        clip.start + clip.duration >= window_.from &&
                        clip.start <= window_.to,
                    )
                    .map((clip) => (
                      <TimelineClip
                        key={clip.id}
                        clip={clip}
                        item={itemsById.get(clip.mediaId)}
                        kind={lane.track.kind}
                        laneHeight={lane.height}
                        pxPerFrame={pxPerFrame}
                        sequenceRate={rate}
                        viewLeft={scroll.left}
                        viewRight={scroll.left + scroll.width}
                        selected={view.selection.includes(clip.id)}
                        linkedSelected={selectedGroup.has(clip.id)}
                        locked={lane.track.locked}
                        onPointerDown={onClipPointerDown}
                        onContextMenu={onClipContextMenu}
                        blade={view.tool === 'blade'}
                      />
                    ))}
                  {shown.texts
                    .filter((text) => text.trackId === lane.track.id)
                    .map((text) => (
                      <TimelineText
                        key={text.id}
                        item={text}
                        pxPerFrame={pxPerFrame}
                        laneHeight={lane.height}
                        selected={view.selection.includes(text.id)}
                        locked={lane.track.locked}
                      />
                    ))}
                </div>
              ))}
              {shown.markers
                .filter((marker) => marker.duration > 0)
                .map((marker) => (
                  <div
                    key={marker.id}
                    aria-hidden
                    className={`pointer-events-none absolute top-0 bottom-0 ${MARKER_CLASSES[marker.colour].band}`}
                    style={{ left: marker.start * pxPerFrame, width: marker.duration * pxPerFrame }}
                  />
                ))}
              <div
                aria-hidden
                data-testid="timeline-playhead"
                className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-red-500"
                style={{ left: playhead * pxPerFrame }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
