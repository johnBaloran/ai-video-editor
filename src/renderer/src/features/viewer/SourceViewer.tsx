/**
 * Source viewer: plays one media item (original or proxy) with frame-accurate stepping.
 * Positions are integer frames at the clip's own rate; seconds only touch the
 * <video> element, always via the shared time module.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { Frames } from '../../../../shared/brand';
import { mediaUrl } from '../../../../shared/media-urls';
import type { MediaItem } from '../../../../shared/model/media';
import { formatTimecode, framesToSeconds, secondsToFrames } from '../../../../shared/time';
import type { Rational } from '../../../../shared/time';
import { EmptyState } from '../../components/Panel';
import { isTypingTarget } from '../../lib/hooks';
import { call, setSourceMark, useAppState } from '../../state/store';
import { runTimelineAction } from '../timeline/run-action';
import { AudioWaveform } from './AudioWaveform';

const SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;
/** J/L shuttle doubles from 1× up to this. */
const MAX_SHUTTLE = 8;

export function SourceViewer(): ReactElement {
  const item = useAppState((state) =>
    state.library.media.find((candidate) => candidate.id === state.viewerMediaId),
  );
  const projectRate = useAppState((state) => state.project?.settings.frameRate);

  if (item === undefined || projectRate === undefined) {
    return (
      <EmptyState
        title="Nothing to play"
        detail="Double-click a clip, or select it and press Enter."
      />
    );
  }
  return <Player key={item.id} item={item} rate={item.info.video?.frameRate ?? projectRate} />;
}

function totalFramesOf(item: MediaItem, rate: Rational): number {
  return Math.max(1, Math.floor((item.info.durationUs * rate.num) / (rate.den * 1_000_000)));
}

/** Seconds at the centre of a frame, so the decoder lands on exactly that frame. */
function frameCentre(frame: Frames, rate: Rational): number {
  return framesToSeconds(frame, rate) + rate.den / rate.num / 2;
}

function Player({
  item,
  rate,
}: {
  readonly item: MediaItem;
  readonly rate: Rational;
}): ReactElement {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const reverseTimer = useRef<number | null>(null);
  const totalFrames = totalFramesOf(item, rate);
  const proxy = item.derived.proxy;
  const proxyReady = proxy?.status === 'ready';

  const [useProxy, setUseProxy] = useState(proxyReady || item.proxyRecommended);
  const [frame, setFrame] = useState<Frames>(toFrames(0));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [shuttle, setShuttle] = useState(0); // +n forward (L), -n reverse (J), 0 = normal
  const [failed, setFailed] = useState(false);
  const marks = useAppState((state) => state.sourceMarks[item.id]);
  const markIn = marks?.in ?? null;
  const markOut = marks?.out ?? null;

  const playingProxy = useProxy && proxyReady;
  const src =
    item.status === 'missing'
      ? null
      : mediaUrl(
          playingProxy ? 'proxy' : 'source',
          item.id,
          playingProxy ? proxy.version : undefined,
        );

  const readFrame = useCallback(() => {
    const video = videoRef.current;
    if (video !== null) {
      setFrame(
        toFrames(Math.min(totalFrames - 1, secondsToFrames(video.currentTime, rate, 'floor'))),
      );
    }
  }, [rate, totalFrames]);

  const stopReverse = (): void => {
    if (reverseTimer.current !== null) {
      window.clearInterval(reverseTimer.current);
      reverseTimer.current = null;
    }
  };

  const seek = useCallback(
    (target: number) => {
      const video = videoRef.current;
      if (video === null) {
        return;
      }
      const clamped = toFrames(Math.max(0, Math.min(totalFrames - 1, Math.round(target))));
      video.currentTime = frameCentre(clamped, rate);
      setFrame(clamped);
    },
    [rate, totalFrames],
  );

  // A jump asked for elsewhere (e.g. a shot in the Inspector): once the video can seek.
  const sourceSeek = useAppState((state) => state.sourceSeek);
  useEffect(() => {
    const video = videoRef.current;
    if (sourceSeek?.mediaId !== item.id || video === null) {
      return undefined;
    }
    if (video.readyState >= 1) {
      video.pause();
      seek(sourceSeek.frame);
      return undefined;
    }
    const whenReady = (): void => {
      seek(sourceSeek.frame);
    };
    video.addEventListener('loadedmetadata', whenReady, { once: true });
    return () => {
      video.removeEventListener('loadedmetadata', whenReady);
    };
  }, [sourceSeek, item.id, seek]);

  const pause = useCallback(() => {
    stopReverse();
    setShuttle(0);
    videoRef.current?.pause();
  }, []);

  const playForward = useCallback((rateMultiplier: number) => {
    stopReverse();
    const video = videoRef.current;
    if (video === null) {
      return;
    }
    video.playbackRate = rateMultiplier;
    void video.play().catch(() => undefined);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (video === null) {
      return;
    }
    if (video.paused && reverseTimer.current === null) {
      setShuttle(0);
      playForward(speed);
    } else {
      pause();
    }
  }, [pause, playForward, speed]);

  /** J: reverse shuttle. <video> can't play backwards, so step frames on a timer (choppier). */
  const shuttleReverse = useCallback(() => {
    const next = shuttle < 0 ? Math.max(shuttle * 2, -MAX_SHUTTLE) : -1;
    setShuttle(next);
    videoRef.current?.pause();
    stopReverse();
    const fps = rate.num / rate.den;
    const intervalMs = 50;
    const step = Math.max(1, Math.round((fps * Math.abs(next) * intervalMs) / 1000));
    reverseTimer.current = window.setInterval(() => {
      const video = videoRef.current;
      if (video === null) {
        return;
      }
      const current = secondsToFrames(video.currentTime, rate, 'floor');
      if (current <= 0) {
        stopReverse();
        setShuttle(0);
        return;
      }
      seek(current - step);
    }, intervalMs);
  }, [rate, seek, shuttle]);

  /** L: forward shuttle, doubling up to 8×. */
  const shuttleForward = useCallback(() => {
    const next = shuttle > 0 ? Math.min(shuttle * 2, MAX_SHUTTLE) : 1;
    setShuttle(next);
    playForward(next);
  }, [playForward, shuttle]);

  // Track the displayed frame precisely while playing.
  useEffect(() => {
    const video = videoRef.current;
    if (video === null || !playing) {
      return undefined;
    }
    let handle = 0;
    const onFrame = (): void => {
      readFrame();
      handle = video.requestVideoFrameCallback(onFrame);
    };
    handle = video.requestVideoFrameCallback(onFrame);
    return () => {
      video.cancelVideoFrameCallback(handle);
    };
  }, [playing, readFrame]);

  useEffect(() => stopReverse, []);

  // Keyboard: Space, J/K/L, arrows (Shift = 10 frames), Home/End.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // Keys the timeline (or another panel) already handled aren't ours.
      if (
        event.defaultPrevented ||
        isTypingTarget(event.target) ||
        event.metaKey ||
        event.ctrlKey
      ) {
        return;
      }
      // Marks use the physical key (⌥I types "ˆ" on a Mac keyboard).
      if (event.code === 'KeyI' || event.code === 'KeyO') {
        event.preventDefault();
        setSourceMark(item.id, event.code === 'KeyI' ? 'in' : 'out', event.altKey ? null : frame);
        return;
      }
      if (event.altKey) {
        return;
      }
      const handled = ((): boolean => {
        switch (event.key) {
          case ' ':
            togglePlay();
            return true;
          case 'k':
          case 'K':
            pause();
            return true;
          case 'l':
          case 'L':
            shuttleForward();
            return true;
          case 'j':
          case 'J':
            shuttleReverse();
            return true;
          case 'ArrowLeft':
            pause();
            seek(frame - (event.shiftKey ? 10 : 1));
            return true;
          case 'ArrowRight':
            pause();
            seek(frame + (event.shiftKey ? 10 : 1));
            return true;
          case 'Home':
            seek(0);
            return true;
          case 'End':
            seek(totalFrames - 1);
            return true;
          case ',':
          case '.':
            runTimelineAction(
              { type: 'placeSource', mode: event.key === ',' ? 'insert' : 'overwrite' },
              () => undefined,
            );
            return true;
          default:
            return false;
        }
      })();
      if (handled) {
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [frame, item.id, pause, seek, shuttleForward, shuttleReverse, togglePlay, totalFrames]);

  const fullscreen = (): void => {
    if (document.fullscreenElement === null) {
      void containerRef.current?.requestFullscreen().catch(() => undefined);
    } else {
      void document.exitFullscreen();
    }
  };

  return (
    <div
      ref={containerRef}
      className="flex h-full flex-col bg-neutral-900"
      data-testid="source-viewer"
    >
      <div className="relative m-2 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded bg-black">
        {src === null ? (
          <p className="text-sm text-red-300">
            The original file is missing. Relink it from the Inspector.
          </p>
        ) : item.kind === 'image' ? (
          <img
            src={src}
            alt={item.fileName}
            draggable={false}
            className="max-h-full max-w-full object-contain"
            // A checkerboard behind the picture shows where a PNG is transparent.
            style={{
              backgroundImage: 'repeating-conic-gradient(#3a3a3a 0% 25%, #2a2a2a 0% 50%)',
              backgroundSize: '16px 16px',
            }}
          />
        ) : (
          <video
            ref={videoRef}
            src={src}
            preload="auto"
            playsInline
            className={`max-h-full max-w-full ${item.kind === 'audio' ? 'hidden' : ''}`}
            onPlay={() => {
              setPlaying(true);
            }}
            onPause={() => {
              setPlaying(false);
              readFrame();
            }}
            onSeeked={readFrame}
            onTimeUpdate={readFrame}
            onLoadedData={() => {
              setFailed(false);
              seek(frame);
            }}
            onError={() => {
              setFailed(true);
            }}
          />
        )}
        {item.kind === 'audio' ? (
          <AudioWaveform
            item={item}
            position={frame / Math.max(1, totalFrames - 1)}
            onSeek={(fraction) => {
              seek(fraction * (totalFrames - 1));
            }}
          />
        ) : null}
        {failed && src !== null ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 p-4 text-center text-sm">
            <p className="text-neutral-200">This format can't be played in the preview.</p>
            {item.kind === 'video' ? (
              proxyReady && !useProxy ? (
                <button
                  type="button"
                  className="rounded bg-neutral-100 px-3 py-1 text-xs text-neutral-900"
                  onClick={() => {
                    setUseProxy(true);
                  }}
                >
                  Use proxy
                </button>
              ) : (
                <button
                  type="button"
                  className="rounded bg-neutral-100 px-3 py-1 text-xs text-neutral-900"
                  onClick={() => {
                    setUseProxy(true);
                    void call('media:createProxies', { mediaIds: [item.id] });
                  }}
                >
                  Create proxy
                </button>
              )
            ) : null}
          </div>
        ) : null}
      </div>

      {markIn !== null || markOut !== null ? (
        <div className="relative mx-2 h-1" data-testid="source-marks">
          <div
            className="absolute top-0 h-1 rounded bg-amber-400/80"
            style={{
              left: `${String(((markIn ?? 0) / Math.max(1, totalFrames - 1)) * 100)}%`,
              right: `${String(100 - ((markOut ?? totalFrames - 1) / Math.max(1, totalFrames - 1)) * 100)}%`,
            }}
          />
        </div>
      ) : null}
      <input
        type="range"
        aria-label="Playhead"
        min={0}
        max={totalFrames - 1}
        step={1}
        value={frame}
        className="mx-2 accent-sky-500"
        onChange={(event) => {
          pause();
          seek(Number(event.target.value));
        }}
      />

      <div className="flex h-9 shrink-0 items-center gap-2 px-2 text-xs">
        <button
          type="button"
          aria-label="Previous frame"
          className="px-1 text-neutral-400 hover:text-white"
          onClick={() => {
            pause();
            seek(frame - 1);
          }}
        >
          ◀︎|
        </button>
        <button
          type="button"
          aria-label={playing || shuttle !== 0 ? 'Pause' : 'Play'}
          className="w-8 rounded bg-neutral-800 py-0.5 text-neutral-100 hover:bg-neutral-700"
          onClick={togglePlay}
        >
          {playing || shuttle !== 0 ? '❚❚' : '▶︎'}
        </button>
        <button
          type="button"
          aria-label="Next frame"
          className="px-1 text-neutral-400 hover:text-white"
          onClick={() => {
            pause();
            seek(frame + 1);
          }}
        >
          |▶︎
        </button>
        <span className="font-mono text-neutral-200 tabular-nums" data-testid="viewer-timecode">
          {formatTimecode(frame, rate)}
        </span>
        <span className="font-mono text-neutral-600 tabular-nums">
          / {formatTimecode(toFrames(totalFrames), rate)}
        </span>
        <button
          type="button"
          title="Mark in (I) · ⌥I clears"
          aria-label="Mark in"
          className={`rounded px-1.5 ${markIn === null ? 'text-neutral-400' : 'text-amber-300'} hover:bg-neutral-800`}
          onClick={() => {
            setSourceMark(item.id, 'in', frame);
          }}
        >
          {markIn === null ? 'In' : `In ${formatTimecode(toFrames(markIn), rate)}`}
        </button>
        <button
          type="button"
          title="Mark out (O) · ⌥O clears"
          aria-label="Mark out"
          className={`rounded px-1.5 ${markOut === null ? 'text-neutral-400' : 'text-amber-300'} hover:bg-neutral-800`}
          onClick={() => {
            setSourceMark(item.id, 'out', frame);
          }}
        >
          {markOut === null ? 'Out' : `Out ${formatTimecode(toFrames(markOut), rate)}`}
        </button>
        <button
          type="button"
          title="Insert at the timeline playhead (,)"
          className="rounded px-1.5 text-neutral-300 hover:bg-neutral-800"
          onClick={() => {
            runTimelineAction({ type: 'placeSource', mode: 'insert' }, () => undefined);
          }}
        >
          Insert
        </button>
        <button
          type="button"
          title="Overwrite at the timeline playhead (.)"
          className="rounded px-1.5 text-neutral-300 hover:bg-neutral-800"
          onClick={() => {
            runTimelineAction({ type: 'placeSource', mode: 'overwrite' }, () => undefined);
          }}
        >
          Overwrite
        </button>
        {shuttle === 0 ? null : (
          <span className="text-sky-400">
            {shuttle > 0 ? '▶︎' : '◀︎'} {Math.abs(shuttle)}×
          </span>
        )}
        <span className="flex-1" />
        <select
          aria-label="Playback speed"
          value={speed}
          className="rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5"
          onChange={(event) => {
            const next = Number(event.target.value);
            setSpeed(next);
            if (videoRef.current !== null) {
              videoRef.current.playbackRate = next;
            }
          }}
        >
          {SPEEDS.map((value) => (
            <option key={value} value={value}>
              {value}×
            </option>
          ))}
        </select>
        {item.kind === 'video' ? (
          <button
            type="button"
            disabled={!proxyReady}
            title={
              proxyReady
                ? 'Switch between proxy and original'
                : 'No proxy yet — create one in the Inspector'
            }
            className="rounded border border-neutral-700 px-1.5 py-0.5 disabled:opacity-40"
            onClick={() => {
              setUseProxy(!useProxy);
            }}
          >
            {playingProxy ? 'Proxy' : 'Original'}
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Fullscreen"
          className="px-1 text-neutral-400 hover:text-white"
          onClick={fullscreen}
        >
          ⛶
        </button>
      </div>
    </div>
  );
}
