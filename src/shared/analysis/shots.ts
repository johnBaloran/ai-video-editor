/**
 * Footage analysis from per-frame stats: where the shots are, a representative frame for each,
 * how bright, sharp, shaky and moving each one is, where its movement peaks, and "wipes" (a hand
 * or object briefly covering the lens) — natural hidden cut points.
 */
import { z } from 'zod';

import { RationalSchema } from '../time';
import type { Rational } from '../time';
import type { FrameStats } from './frame-stats';
import { STATS_HEIGHT, STATS_WIDTH } from './frame-stats';

export const DIRECTIONS = ['still', 'left', 'right', 'up', 'down'] as const;
export const DirectionSchema = z.enum(DIRECTIONS);
export type Direction = z.infer<typeof DirectionSchema>;

export const ShotSchema = z
  .object({
    /** Source frames, `to` exclusive. */
    from: z.number().int().min(0),
    to: z.number().int().positive(),
    /** The sharpest frame in the middle half: the shot's picture. */
    keyFrame: z.number().int().min(0),
    /** Mean luma 0–255. */
    brightness: z.number().min(0).max(255),
    /** 0 (very soft) – 1 (crisp). */
    sharpness: z.number().min(0).max(1),
    /** 0 (steady) – 1 (very shaky): jitter on top of the smooth camera movement. */
    shake: z.number().min(0).max(1),
    /** Which way the picture moves (the camera moves the other way). */
    direction: DirectionSchema,
    /** Smooth movement speed in frame widths per second. */
    speed: z.number().min(0),
    /** Where the movement is fastest (a cut-on-action point), or null for a still shot. */
    motionPeak: z.number().int().min(0).nullable(),
  })
  .readonly();
export type Shot = z.infer<typeof ShotSchema>;

export const WipeSchema = z
  .object({
    /** The darkest / most covered frame: where to cut. */
    frame: z.number().int().min(0),
    from: z.number().int().min(0),
    to: z.number().int().positive(),
  })
  .readonly();
export type Wipe = z.infer<typeof WipeSchema>;

export const FootageAnalysisSchema = z
  .object({
    version: z.literal(1),
    rate: RationalSchema,
    frames: z.number().int().min(0),
    shots: z.array(ShotSchema).readonly(),
    wipes: z.array(WipeSchema).readonly(),
  })
  .readonly();
export type FootageAnalysis = z.infer<typeof FootageAnalysisSchema>;

/** A cut: change at least this much (0–255) and this many times the local typical change. */
const CUT_MIN_CHANGE = 25;
const CUT_RATIO = 4;
/**
 * Sharpness (mean |Laplacian| at 160×90) that counts as fully crisp. Real footage measures about
 * 20 (open sky, a person) to 58 (a forest); it reflects detail as well as focus, so it's most
 * useful for comparing shots with each other.
 */
const SHARP_REFERENCE = 40;
/** Jitter (pixels per frame at 160 wide, RMS) that counts as very shaky. */
const SHAKE_REFERENCE = 1.5;
/** Below this smooth speed (frame widths per second) a shot counts as still. */
const STILL_SPEED = 0.03;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const round = (value: number, places = 3): number => Number(value.toFixed(places));

function median(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? 0;
}

function movingAverage(values: readonly number[], radius: number): number[] {
  return values.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) {
      sum += values[j] ?? 0;
      n++;
    }
    return n === 0 ? 0 : sum / n;
  });
}

/** Runs where the picture is briefly covered: much darker or much softer than around it. */
function findWipes(stats: readonly FrameStats[], fps: number): Wipe[] {
  const window = Math.round(fps * 1.5);
  const minLength = Math.max(2, Math.round(fps * 0.06));
  const maxLength = Math.round(fps * 2);
  const covered = stats.map((frame, i) => {
    const around = stats.slice(Math.max(0, i - window), i + window + 1);
    const typicalBrightness = median(around.map((s) => s.brightness));
    const typicalSharpness = median(around.map((s) => s.sharpness));
    return (
      frame.brightness < typicalBrightness * 0.35 ||
      (frame.sharpness < typicalSharpness * 0.25 && frame.brightness < typicalBrightness * 0.7)
    );
  });
  const wipes: Wipe[] = [];
  let start = -1;
  covered.forEach((on, i) => {
    if (on && start === -1) {
      start = i;
    }
    const ends = start !== -1 && (!on || i === covered.length - 1);
    if (ends) {
      const end = on ? i + 1 : i;
      const length = end - start;
      // A wipe starts and ends inside the footage (not a dark opening or ending).
      if (length >= minLength && length <= maxLength && start > 0 && end < stats.length) {
        let darkest = start;
        for (let j = start; j < end; j++) {
          if ((stats[j]?.brightness ?? 0) < (stats[darkest]?.brightness ?? 0)) {
            darkest = j;
          }
        }
        wipes.push({ frame: darkest, from: start, to: end });
      }
      start = -1;
    }
  });
  return wipes;
}

function findCuts(stats: readonly FrameStats[], wipes: readonly Wipe[], fps: number): number[] {
  const window = Math.round(fps);
  const minGap = Math.round(fps * 0.5);
  const cuts: number[] = [];
  stats.forEach((frame, i) => {
    if (i === 0) {
      return;
    }
    // Inside or right next to a wipe, the wipe is the boundary.
    if (wipes.some((wipe) => i >= wipe.from - 1 && i <= wipe.to + 1)) {
      return;
    }
    const around = stats
      .slice(Math.max(1, i - window), i + window + 1)
      .filter((_, j) => Math.max(1, i - window) + j !== i)
      .map((s) => s.change);
    const typical = Math.max(1, median(around));
    if (frame.change >= CUT_MIN_CHANGE && frame.change >= CUT_RATIO * typical) {
      const last = cuts[cuts.length - 1];
      if (last === undefined || i - last >= minGap) {
        cuts.push(i);
      }
    }
  });
  return cuts;
}

function describeShot(stats: readonly FrameStats[], from: number, to: number, fps: number): Shot {
  const frames = stats.slice(from, to);
  const middleFrom = from + Math.floor((to - from) / 4);
  const middleTo = Math.max(middleFrom + 1, to - Math.floor((to - from) / 4));
  let keyFrame = middleFrom;
  for (let i = middleFrom; i < middleTo; i++) {
    if ((stats[i]?.sharpness ?? 0) > (stats[keyFrame]?.sharpness ?? 0)) {
      keyFrame = i;
    }
  }
  // Movement in pixels per frame (at 160×90); the shot's first frame has no previous frame here.
  const dx = frames.map((s, i) => (i === 0 ? 0 : s.dx * STATS_WIDTH));
  const dy = frames.map((s, i) => (i === 0 ? 0 : s.dy * STATS_HEIGHT));
  const radius = Math.max(1, Math.round(fps / 4));
  const smoothX = movingAverage(dx, radius);
  const smoothY = movingAverage(dy, radius);
  let jitter = 0;
  for (let i = 1; i < frames.length; i++) {
    jitter += ((dx[i] ?? 0) - (smoothX[i] ?? 0)) ** 2 + ((dy[i] ?? 0) - (smoothY[i] ?? 0)) ** 2;
  }
  const shake = frames.length < 2 ? 0 : Math.sqrt(jitter / (frames.length - 1)) / SHAKE_REFERENCE;
  const meanX = smoothX.reduce((a, b) => a + b, 0) / Math.max(1, frames.length);
  const meanY = smoothY.reduce((a, b) => a + b, 0) / Math.max(1, frames.length);
  const speed = (Math.hypot(meanX, meanY) * fps) / STATS_WIDTH;
  const direction: Direction =
    speed < STILL_SPEED
      ? 'still'
      : Math.abs(meanX) >= Math.abs(meanY)
        ? meanX > 0
          ? 'right'
          : 'left'
        : meanY > 0
          ? 'down'
          : 'up';
  let peak: number | null = null;
  if (direction !== 'still') {
    let fastest = -1;
    smoothX.forEach((x, i) => {
      const v = Math.hypot(x, smoothY[i] ?? 0);
      if (i > 0 && v > fastest) {
        fastest = v;
        peak = from + i;
      }
    });
  }
  return {
    from,
    to,
    keyFrame,
    brightness: round(
      frames.reduce((sum, s) => sum + s.brightness, 0) / Math.max(1, frames.length),
      1,
    ),
    sharpness: round(clamp01(median(frames.map((s) => s.sharpness)) / SHARP_REFERENCE)),
    shake: round(clamp01(shake)),
    direction,
    speed: round(speed),
    motionPeak: peak,
  };
}

export function analyseFootage(stats: readonly FrameStats[], rate: Rational): FootageAnalysis {
  const fps = rate.num / rate.den;
  if (stats.length === 0) {
    return { version: 1, rate, frames: 0, shots: [], wipes: [] };
  }
  const wipes = findWipes(stats, fps);
  const cuts = findCuts(stats, wipes, fps);
  const bounds = [0, ...cuts, stats.length];
  const shots = bounds
    .slice(0, -1)
    .map((from, i) => describeShot(stats, from, bounds[i + 1] ?? from + 1, fps));
  return { version: 1, rate, frames: stats.length, shots, wipes };
}

/** How the camera moved (the picture moves the other way). */
export const CAMERA_MOVES: Readonly<Record<Direction, string>> = {
  still: 'Still',
  left: 'Pans right',
  right: 'Pans left',
  up: 'Tilts down',
  down: 'Tilts up',
};

/** Plain-language tags for a shot. */
export function shotTags(shot: Shot): string[] {
  const tags = [CAMERA_MOVES[shot.direction]];
  tags.push(shot.shake < 0.2 ? 'Steady' : shot.shake < 0.5 ? 'Some shake' : 'Shaky');
  if (shot.brightness < 60) {
    tags.push('Dark');
  } else if (shot.brightness > 190) {
    tags.push('Bright');
  }
  if (shot.sharpness < 0.35) {
    tags.push('Soft');
  }
  return tags;
}
