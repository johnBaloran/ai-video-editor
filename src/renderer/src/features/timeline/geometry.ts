/**
 * Timeline layout maths: zoom, pixel ↔ frame conversion, lanes, ruler ticks and snapping. Pure
 * (no DOM), so it is unit-tested in tests/unit/timeline-geometry.test.ts.
 */
import { toFrames } from '../../../../shared/brand';
import type { Frames } from '../../../../shared/brand';
import type { Clip, Track } from '../../../../shared/model/timeline';
import type { Rational } from '../../../../shared/time';
import { nominalFps } from '../../../../shared/time';

export const HEADER_WIDTH = 140;
export const RULER_HEIGHT = 26;
export const LANE_HEIGHT = { video: 60, audio: 46 } as const;
/** Pixels per frame. 0.02 shows ~1.4 h across 3000 px at 30 fps; 24 shows single frames. */
export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 24;
export const DEFAULT_ZOOM = 2;
/** Snap when within this many pixels. */
export const SNAP_PIXELS = 8;

export function clampZoom(pxPerFrame: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pxPerFrame));
}

export function frameToX(frame: number, pxPerFrame: number): number {
  return frame * pxPerFrame;
}

/** The frame under an x position (frame cells: x in [f·z, (f+1)·z) is frame f). */
export function xToFrame(x: number, pxPerFrame: number): Frames {
  return toFrames(Math.max(0, Math.floor(x / pxPerFrame)));
}

/** The frame boundary nearest an x position (for edits, which happen between frames). */
export function xToBoundary(x: number, pxPerFrame: number): Frames {
  return toFrames(Math.max(0, Math.round(x / pxPerFrame)));
}

/** Zoom that fits `frames` into `width` pixels (with a little room at the end). */
export function fitZoom(frames: number, width: number): number {
  return frames <= 0 || width <= 0 ? DEFAULT_ZOOM : clampZoom((width * 0.95) / frames);
}

export interface Lane {
  readonly track: Track;
  readonly top: number;
  readonly height: number;
}

/** Video tracks top-down from the highest (V2 above V1), then audio from A1 down. */
export function laneLayout(tracks: readonly Track[]): Lane[] {
  const video = tracks.filter((t) => t.kind === 'video').sort((a, b) => b.index - a.index);
  const audio = tracks.filter((t) => t.kind === 'audio').sort((a, b) => a.index - b.index);
  let top = 0;
  return [...video, ...audio].map((track) => {
    const lane = { track, top, height: LANE_HEIGHT[track.kind] };
    top += lane.height;
    return lane;
  });
}

export function laneAt(lanes: readonly Lane[], y: number): Lane | undefined {
  return lanes.find((lane) => y >= lane.top && y < lane.top + lane.height);
}

export function lanesHeight(lanes: readonly Lane[]): number {
  const last = lanes.at(-1);
  return last === undefined ? 0 : last.top + last.height;
}

/** Ruler label spacing in frames: the smallest "nice" step at least `minPixels` apart. */
export function rulerStep(pxPerFrame: number, rate: Rational, minPixels = 90): number {
  const fps = nominalFps(rate);
  const seconds = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  const steps = [1, 2, 5, 10, ...seconds.map((s) => s * fps)];
  return steps.find((step) => step * pxPerFrame >= minPixels) ?? 7200 * fps;
}

/** Edges other clips can snap to: clip starts and ends, the playhead and zero. */
export function snapTargets(
  clips: readonly Clip[],
  exclude: ReadonlySet<string>,
  playhead: number,
): number[] {
  const targets = new Set<number>([0, playhead]);
  for (const clip of clips) {
    if (!exclude.has(clip.id)) {
      targets.add(clip.start);
      targets.add(clip.start + clip.duration);
    }
  }
  return [...targets];
}

/**
 * Adjusts `delta` so that one of `edges` (moved by delta) lands on the nearest target, if any is
 * within `threshold` frames. Returns the adjusted delta.
 */
export function snapDelta(
  edges: readonly number[],
  delta: number,
  targets: readonly number[],
  threshold: number,
): number {
  let best: number | null = null;
  for (const edge of edges) {
    for (const target of targets) {
      const adjust = target - (edge + delta);
      if (Math.abs(adjust) <= threshold && (best === null || Math.abs(adjust) < Math.abs(best))) {
        best = adjust;
      }
    }
  }
  return delta + (best ?? 0);
}

/**
 * The largest step towards `delta` (from 0, which must be valid) that `isValid` accepts. Assumes
 * validity only fails beyond some point, so a binary search finds the limit.
 */
export function clampDelta(delta: number, isValid: (candidate: number) => boolean): number {
  if (delta === 0 || isValid(delta)) {
    return delta;
  }
  let good = 0;
  let bad = delta;
  while (Math.abs(bad - good) > 1) {
    const middle = good + Math.trunc((bad - good) / 2);
    if (isValid(middle)) {
      good = middle;
    } else {
      bad = middle;
    }
  }
  return good;
}

/** Frames visible in a scroll viewport, with a margin so clips don't pop in at the edges. */
export function visibleFrames(
  scrollLeft: number,
  width: number,
  pxPerFrame: number,
): { readonly from: number; readonly to: number } {
  const margin = width * 0.5;
  return {
    from: Math.max(0, Math.floor((scrollLeft - margin) / pxPerFrame)),
    to: Math.ceil((scrollLeft + width + margin) / pxPerFrame),
  };
}
