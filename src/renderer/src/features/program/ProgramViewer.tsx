import { useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { MediaItem } from '../../../../shared/model/media';
import { IDENTITY_TRANSFORM } from '../../../../shared/model/timeline';
import type { SequenceTimeline, Transform } from '../../../../shared/model/timeline';
import { sequenceDuration } from '../../../../shared/timeline/invariants';
import { formatTimecode } from '../../../../shared/time';
import { EmptyState } from '../../components/Panel';
import { isTypingTarget } from '../../lib/hooks';
import {
  activeSequence,
  setTransformPreview,
  updateTimelineView,
  useAppState,
} from '../../state/store';
import { keyInput, timelineAction } from '../timeline/keymap';
import { MasterMeter } from './MasterMeter';
import { CornerPinHandles } from './CornerPinHandles';
import { TwoUpView } from './TwoUpView';
import { runTimelineAction, sendTimelineCommand } from '../timeline/run-action';
import { PlaybackEngine } from './engine';
import { soloed } from './solo';

/** Plays the sequence (the timeline) in the viewer. */
export function ProgramViewer(): ReactElement {
  const sequence = useAppState(activeSequence);
  const media = useAppState((state) => state.library.media);
  if (sequence === undefined) {
    return <EmptyState title="No sequence" detail="Open or create a project to start editing." />;
  }
  return <Program sequence={sequence} media={media} />;
}

function Program({
  sequence,
  media,
}: {
  readonly sequence: SequenceTimeline;
  readonly media: readonly MediaItem[];
}): ReactElement {
  const playhead = useAppState((state) => state.timelineView.playhead);
  const playing = useAppState((state) => state.timelineView.playing);
  const transformPreview = useAppState((state) => state.transformPreview);
  const colourPreview = useAppState((state) => state.colourPreview);
  const opacityPreview = useAppState((state) => state.opacityPreview);
  const trimFrames = useAppState((state) => state.trimFrames);
  const selection = useAppState((state) => state.timelineView.selection);
  const solo = useAppState((state) => state.timelineView.soloTrackId);
  /** The selected text, when it's corner-pinned (its handles show over the viewer). */
  const pinned = sequence.texts.find(
    (text) => text.corners !== null && selection.includes(text.id),
  );
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      setCanvasSize({ width: canvas.clientWidth, height: canvas.clientHeight });
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
    };
  }, []);
  /** Before/after divider position (0–1 of the frame width), or null when off. */
  const [split, setSplit] = useState<number | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<PlaybackEngine | null>(null);
  const readMeter = useCallback(
    () => engineRef.current?.meterReading() ?? { peakDb: -Infinity, clipped: false },
    [],
  );
  /** The last frame the engine reported, so its own updates aren't mistaken for user seeks. */
  const reported = useRef(-1);
  const [driftMs, setDriftMs] = useState(0);
  const rate = sequence.sequence.frameRate;
  const duration = sequenceDuration(sequence);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (host === null || canvas === null) {
      return undefined;
    }
    const engine = new PlaybackEngine(host, canvas, {
      onFrame: (frame) => {
        reported.current = frame;
        updateTimelineView({ playhead: frame });
      },
      onStop: (frame) => {
        reported.current = frame;
        updateTimelineView({ playhead: frame, playing: false });
      },
    });
    engineRef.current = engine;
    const observer = new ResizeObserver(() => {
      const { width, height } = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(width * window.devicePixelRatio));
      canvas.height = Math.max(1, Math.round(height * window.devicePixelRatio));
      if (!engine.isPlaying) {
        engine.seek(engine.currentFrame);
      }
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.update(soloed(sequence, solo), media);
  }, [sequence, media, solo]);

  useEffect(() => {
    const engine = engineRef.current;
    if (engine !== null) {
      engine.setPreviewTransform(
        transformPreview?.clipId ?? '',
        transformPreview?.transform ?? null,
      );
    }
  }, [transformPreview]);

  useEffect(() => {
    engineRef.current?.setPreviewColour(colourPreview?.clipId ?? '', colourPreview?.colour ?? null);
  }, [colourPreview]);

  useEffect(() => {
    engineRef.current?.setPreviewOpacity(
      opacityPreview?.clipId ?? '',
      opacityPreview?.opacity ?? null,
    );
  }, [opacityPreview]);

  useEffect(() => {
    engineRef.current?.setCompareSplit(split);
  }, [split]);

  /** While before/after is on, dragging on the picture moves the divider. */
  const dragDivider = (event: PointerEvent<HTMLCanvasElement>): void => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const aspect = sequence.sequence.width / sequence.sequence.height;
    const frameWidth = Math.min(bounds.width, bounds.height * aspect);
    const frameLeft = bounds.left + (bounds.width - frameWidth) / 2;
    const at = (clientX: number): number =>
      Math.min(1, Math.max(0, (clientX - frameLeft) / frameWidth));
    setSplit(at(event.clientX));
    const onMove = (move: globalThis.PointerEvent): void => {
      setSplit(at(move.clientX));
    };
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  /** Dragging the picture moves the clip under the playhead (and selects it). */
  const onCanvasPointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    if (split !== null) {
      dragDivider(event);
      return;
    }
    const engine = engineRef.current;
    const clipId = engine?.topVideoClipId() ?? null;
    const clip = sequence.clips.find((candidate) => candidate.id === clipId);
    if (event.button !== 0 || engine === null || clip === undefined || playing) {
      return;
    }
    updateTimelineView({ selection: [clip.id] });
    const bounds = event.currentTarget.getBoundingClientRect();
    const aspect = sequence.sequence.width / sequence.sequence.height;
    const frameWidth = Math.min(bounds.width, bounds.height * aspect);
    const frameHeight = frameWidth / aspect;
    const start = { x: event.clientX, y: event.clientY };
    const base = clip.transform ?? IDENTITY_TRANSFORM;
    let latest: Transform = base;
    const onMove = (move: globalThis.PointerEvent): void => {
      latest = {
        scale: base.scale,
        x: Math.min(3, Math.max(-3, base.x + (move.clientX - start.x) / frameWidth)),
        y: Math.min(3, Math.max(-3, base.y + (move.clientY - start.y) / frameHeight)),
      };
      setTransformPreview({ clipId: clip.id, transform: latest });
    };
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setTransformPreview(null);
      if (latest !== base) {
        sendTimelineCommand({
          type: 'clip.transform',
          sequenceId: sequence.sequence.id,
          clipIds: [clip.id],
          transform: latest,
        });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    const engine = engineRef.current;
    if (engine === null) {
      return;
    }
    if (playing) {
      // Start, or restart from a playhead the user moved while playing.
      if (!engine.isPlaying || playhead !== reported.current) {
        reported.current = playhead;
        engine.play(playhead);
      }
    } else {
      if (engine.isPlaying) {
        engine.pause();
        setDriftMs(Math.round(engine.syncStats().maxDriftMs));
      }
      if (playhead !== engine.currentFrame) {
        engine.seek(playhead);
      }
    }
  }, [playhead, playing]);

  const step = (frames: number): void => {
    updateTimelineView({
      playing: false,
      playhead: Math.min(Math.max(0, duration - 1), Math.max(0, playhead + frames)),
    });
  };
  const togglePlay = (): void => {
    if (!playing && playhead >= duration - 1) {
      updateTimelineView({ playing: duration > 0, playhead: 0 });
    } else {
      updateTimelineView({ playing: !playing && duration > 0 });
    }
  };

  /** Same shortcuts as the timeline (Space, J/K/L-style play keys, arrows, blade, …). */
  const onKeyDown = (event: KeyboardEvent): void => {
    if (isTypingTarget(event.target)) {
      return;
    }
    const action = timelineAction(keyInput(event));
    if (action !== null) {
      event.preventDefault();
      runTimelineAction(action, () => undefined);
    }
  };

  return (
    <div
      className="flex h-full flex-col outline-none"
      tabIndex={0}
      data-testid="program-viewer"
      onKeyDown={onKeyDown}
    >
      <div className="relative min-h-0 flex-1 bg-neutral-900">
        <canvas
          ref={canvasRef}
          data-testid="program-canvas"
          title="Drag to reposition the clip under the playhead"
          onPointerDown={onCanvasPointerDown}
          data-max-drift-ms={driftMs}
          className="absolute inset-0 h-full w-full"
        />
        {/* Media elements live here, out of sight; the canvas shows the picture. */}
        <div
          ref={hostRef}
          aria-hidden
          className="pointer-events-none absolute h-px w-px overflow-hidden opacity-0"
        />
        {pinned !== undefined && canvasSize !== null ? (
          <CornerPinHandles
            sequence={sequence}
            item={pinned}
            playhead={playhead}
            bounds={canvasSize}
          />
        ) : null}
        {trimFrames === null ? null : (
          <TwoUpView left={trimFrames.left} right={trimFrames.right} media={media} />
        )}
        {duration === 0 ? (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-neutral-500">
            Drag media onto the timeline to start a cut.
          </p>
        ) : null}
      </div>
      <div className="flex h-10 shrink-0 items-center gap-1 border-t border-neutral-800 px-2">
        <button
          type="button"
          aria-label="Go to start"
          className="h-7 rounded px-2 text-xs text-neutral-300 hover:bg-neutral-800"
          onClick={() => {
            updateTimelineView({ playing: false, playhead: 0 });
          }}
        >
          ⏮
        </button>
        <button
          type="button"
          aria-label="Previous frame"
          className="h-7 rounded px-2 text-xs text-neutral-300 hover:bg-neutral-800"
          onClick={() => {
            step(-1);
          }}
        >
          ◀︎
        </button>
        <button
          type="button"
          aria-label={playing ? 'Pause timeline' : 'Play timeline'}
          disabled={duration === 0}
          className="h-7 w-10 rounded bg-neutral-800 text-sm text-neutral-100 hover:bg-neutral-700 disabled:opacity-40"
          onClick={togglePlay}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <button
          type="button"
          aria-label="Next frame"
          className="h-7 rounded px-2 text-xs text-neutral-300 hover:bg-neutral-800"
          onClick={() => {
            step(1);
          }}
        >
          ▶︎
        </button>
        <button
          type="button"
          aria-pressed={split !== null}
          title="Compare the picture before and after grading — drag on the picture to move the divider"
          className={`ml-1 h-7 rounded px-2 text-xs hover:bg-neutral-800 ${split === null ? 'text-neutral-300' : 'bg-sky-900 text-sky-100'}`}
          onClick={() => {
            setSplit(split === null ? 0.5 : null);
          }}
        >
          Before/after
        </button>
        <span data-testid="program-timecode" className="ml-2 font-mono text-xs text-neutral-200">
          {formatTimecode(toFrames(playhead), rate)}
        </span>
        <span className="font-mono text-xs text-neutral-500">
          / {formatTimecode(duration, rate)}
        </span>
        <MasterMeter
          playing={playing}
          read={readMeter}
          onReset={() => {
            engineRef.current?.resetClipWarning();
          }}
        />
      </div>
    </div>
  );
}
