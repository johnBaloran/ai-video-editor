import { useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent, ReactElement } from 'react';

import { mediaUrl } from '../../../../shared/media-urls';
import { displaySize, FILMSTRIP_FRAMES, mediaName } from '../../../../shared/model/media';
import type { MediaItem } from '../../../../shared/model/media';
import { playedFrames } from '../../../../shared/timeline/speed';
import { framesBeforeCut } from '../../../../shared/timeline/transitions';
import { TRANSITION_NAMES } from './transition-names';
import type { Clip, TrackKind } from '../../../../shared/model/timeline';
import type { Rational } from '../../../../shared/time';
import { PEAKS_PER_SECOND, usePeaks } from '../../lib/peaks';

const LABEL_HEIGHT = 15;
const HANDLE_WIDTH = 6;

export type ClipPart = 'body' | 'start' | 'end';

interface TimelineClipProps {
  readonly clip: Clip;
  readonly item: MediaItem | undefined;
  readonly kind: TrackKind;
  readonly laneHeight: number;
  readonly pxPerFrame: number;
  readonly sequenceRate: Rational;
  /** Visible horizontal window of the timeline content, in pixels. */
  readonly viewLeft: number;
  readonly viewRight: number;
  readonly selected: boolean;
  readonly linkedSelected: boolean;
  readonly locked: boolean;
  readonly onPointerDown: (event: PointerEvent, clip: Clip, part: ClipPart) => void;
  readonly onContextMenu: (event: MouseEvent, clip: Clip) => void;
  /** The blade tool is on: clicking cuts, so there are no trim handles. */
  readonly blade: boolean;
}

/** Seconds into the source at x pixels from the clip's left edge (display only). */
function sourceSeconds(
  clip: Clip,
  x: number,
  props: TimelineClipProps,
  sourceRate: number,
): number {
  const sequenceFps = props.sequenceRate.num / props.sequenceRate.den;
  return clip.sourceIn / sourceRate + playedFrames(clip.speed, x / props.pxPerFrame) / sequenceFps;
}

function sourceRateOf(item: MediaItem): number {
  const { video, audio } = item.info;
  if (video !== null) {
    return video.frameRate.num / video.frameRate.den;
  }
  return audio?.sampleRate ?? 1;
}

/** A still's thumbnail repeated along the clip (the picture doesn't change over time). */
function StillStrip({
  item,
  height,
}: {
  readonly item: MediaItem;
  readonly height: number;
}): ReactElement | null {
  const thumbnail = item.derived.thumbnail;
  if (thumbnail?.status !== 'ready') {
    return null;
  }
  return (
    <div
      className="pointer-events-none absolute left-0 right-0 bottom-0.5 opacity-80"
      style={{
        height,
        backgroundImage: `url("${mediaUrl('thumbnail', item.id, thumbnail.version)}")`,
        backgroundRepeat: 'repeat-x',
        backgroundSize: 'auto 100%',
      }}
    />
  );
}

function Filmstrip(
  props: TimelineClipProps & {
    readonly item: MediaItem;
    readonly left: number;
    readonly width: number;
  },
): ReactElement | null {
  const { item, clip, left, width, viewLeft, viewRight } = props;
  const filmstrip = item.derived.filmstrip;
  const video = item.info.video;
  if (filmstrip?.status !== 'ready' || video === null) {
    return null;
  }
  const size = displaySize(video);
  const height = props.laneHeight - LABEL_HEIGHT - 4;
  const tileWidth = Math.max(16, (height * size.width) / size.height);
  const url = mediaUrl('filmstrip', item.id, filmstrip.version);
  const durationSeconds = item.info.durationUs / 1_000_000;
  const rate = sourceRateOf(item);
  const first = Math.max(0, Math.floor((viewLeft - left) / tileWidth));
  const last = Math.min(Math.ceil(width / tileWidth), Math.ceil((viewRight - left) / tileWidth));
  const tiles: ReactElement[] = [];
  for (let index = first; index < last; index++) {
    const x = index * tileWidth;
    const seconds = sourceSeconds(clip, x + tileWidth / 2, props, rate);
    const frame = Math.min(
      FILMSTRIP_FRAMES - 1,
      Math.max(0, Math.floor((seconds / Math.max(durationSeconds, 0.001)) * FILMSTRIP_FRAMES)),
    );
    tiles.push(
      <div
        key={index}
        className="absolute top-0"
        style={{
          left: x,
          width: tileWidth,
          height,
          backgroundImage: `url("${url}")`,
          backgroundSize: `${String(tileWidth * FILMSTRIP_FRAMES)}px ${String(height)}px`,
          backgroundPosition: `${String(-frame * tileWidth)}px 0`,
        }}
      />,
    );
  }
  return (
    <div
      className="pointer-events-none absolute right-0 left-0 overflow-hidden opacity-90"
      style={{ top: LABEL_HEIGHT, height }}
    >
      {tiles}
    </div>
  );
}

function Waveform(
  props: TimelineClipProps & {
    readonly item: MediaItem;
    readonly left: number;
    readonly width: number;
  },
): ReactElement {
  const { item, clip, left, width, viewLeft, viewRight } = props;
  const peaks = usePeaks(item);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Only the visible part of the clip gets a canvas (clips can be far wider than the screen).
  const from = Math.max(0, Math.floor(viewLeft - left));
  const to = Math.min(width, Math.ceil(viewRight - left));
  const visible = Math.max(0, to - from);
  const height = props.laneHeight - LABEL_HEIGHT - 4;
  const rate = sourceRateOf(item);
  // Source seconds at clip x = startSeconds + x × secondsPerPixel (display only).
  const startSeconds = clip.sourceIn / rate;
  const secondsPerPixel = props.sequenceRate.den / (props.sequenceRate.num * props.pxPerFrame);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (canvas === null || context === null || context === undefined) {
      return;
    }
    const ratio = window.devicePixelRatio;
    canvas.width = Math.max(1, Math.round(visible * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, visible, height);
    if (peaks === null || peaks.length === 0) {
      return;
    }
    context.fillStyle = 'rgba(167, 243, 208, 0.85)';
    const mid = height / 2;
    for (let x = 0; x < visible; x++) {
      const seconds = startSeconds + (from + x) * secondsPerPixel;
      const start = Math.floor(seconds * PEAKS_PER_SECOND);
      const end = Math.max(start + 1, Math.floor((seconds + secondsPerPixel) * PEAKS_PER_SECOND));
      let peak = 0;
      for (let index = start; index < end; index++) {
        peak = Math.max(peak, peaks[index] ?? 0);
      }
      // Square-root scale so quiet recordings (ambience, distant speech) stay visible.
      const bar = Math.max(0.5, Math.sqrt(peak / 255) * mid * 0.95);
      context.fillRect(x, mid - bar, 1, bar * 2);
    }
  }, [peaks, visible, from, height, startSeconds, secondsPerPixel]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute"
      style={{ left: from, top: LABEL_HEIGHT, width: visible, height }}
    />
  );
}

export function TimelineClip(props: TimelineClipProps): ReactElement {
  const { clip, item, kind, pxPerFrame, selected, linkedSelected, locked, onPointerDown, blade } =
    props;
  const left = clip.start * pxPerFrame;
  const width = Math.max(1, clip.duration * pxPerFrame);
  const missing = item === undefined || item.status === 'missing';
  const tone =
    kind === 'video' ? 'bg-sky-800/80 border-sky-600' : 'bg-emerald-900/80 border-emerald-700';
  const ring = selected
    ? 'ring-2 ring-amber-300 z-10'
    : linkedSelected
      ? 'ring-1 ring-amber-300/60'
      : '';
  const name = item === undefined ? 'Missing media' : mediaName(item);
  const handles = !locked && !blade && width > HANDLE_WIDTH * 3;

  const transition = clip.transition;
  const marker =
    transition === undefined ? null : (
      // Centred on the cut: the frames of the transition before and after it.
      <div
        data-testid="transition-marker"
        title={`${TRANSITION_NAMES[transition.kind]} · ${String(transition.duration)} frames`}
        className="pointer-events-none absolute top-0.5 z-10 rounded-sm border border-white/70 bg-gradient-to-r from-black/50 to-white/40"
        style={{
          left: left - framesBeforeCut(transition) * pxPerFrame,
          width: Math.max(4, transition.duration * pxPerFrame),
          height: LABEL_HEIGHT,
        }}
      />
    );

  return (
    <>
      {marker}
      <div
        role="button"
        aria-label={`${kind === 'video' ? 'Video' : 'Audio'} clip ${name}`}
        aria-pressed={selected}
        data-testid="timeline-clip"
        className={`absolute top-0.5 overflow-hidden rounded-sm border ${tone} ${ring} ${missing ? 'bg-red-950/80' : ''} ${locked ? 'opacity-60' : ''}`}
        style={{ left, width, height: props.laneHeight - 4 }}
        onPointerDown={(event) => {
          onPointerDown(event, clip, 'body');
        }}
        onContextMenu={(event) => {
          props.onContextMenu(event, clip);
        }}
      >
        <div
          className="pointer-events-none truncate px-1.5 text-[10px] leading-[15px] text-neutral-100"
          style={{ height: LABEL_HEIGHT }}
        >
          {clip.linkId !== null ? '⛓ ' : ''}
          {name}
        </div>
        {item !== undefined && kind === 'video' && item.kind === 'image' ? (
          <StillStrip item={item} height={props.laneHeight - LABEL_HEIGHT - 4} />
        ) : null}
        {item !== undefined && kind === 'video' && item.kind !== 'image' ? (
          <Filmstrip {...props} item={item} left={left} width={width} />
        ) : null}
        {item !== undefined && kind === 'audio' ? (
          <Waveform {...props} item={item} left={left} width={width} />
        ) : null}
        {handles ? (
          <>
            <div
              aria-label="Trim start"
              title="Drag to trim the start · hold ⌥ to ripple"
              className="absolute top-0 left-0 h-full cursor-ew-resize hover:bg-amber-300/40"
              style={{ width: HANDLE_WIDTH }}
              onPointerDown={(event) => {
                event.stopPropagation();
                onPointerDown(event, clip, 'start');
              }}
            />
            <div
              aria-label="Trim end"
              title="Drag to trim the end · hold ⌥ to ripple"
              className="absolute top-0 right-0 h-full cursor-ew-resize hover:bg-amber-300/40"
              style={{ width: HANDLE_WIDTH }}
              onPointerDown={(event) => {
                event.stopPropagation();
                onPointerDown(event, clip, 'end');
              }}
            />
          </>
        ) : null}
      </div>
    </>
  );
}
