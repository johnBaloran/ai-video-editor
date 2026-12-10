/**
 * Frame-accurate time (ADR-0002, docs/DATA_MODEL.md#time).
 *
 * Frame rates are rationals; timeline positions are integer Frames. Float seconds only appear at
 * I/O edges (video element, FFmpeg args) and are produced exclusively by this module.
 */
import { z } from 'zod';

import { toFrames } from './brand';
import type { Frames } from './brand';

export interface Rational {
  readonly num: number;
  readonly den: number;
}

export const RationalSchema = z
  .object({
    num: z.number().int().positive().max(1_000_000),
    den: z.number().int().positive().max(1_000_000),
  })
  .readonly();

/** Supported project frame rates (MASTER_PROMPT.md §15). */
export const FRAME_RATES = {
  '23.976': { num: 24000, den: 1001 },
  '24': { num: 24, den: 1 },
  '25': { num: 25, den: 1 },
  '29.97': { num: 30000, den: 1001 },
  '30': { num: 30, den: 1 },
  '50': { num: 50, den: 1 },
  '59.94': { num: 60000, den: 1001 },
  '60': { num: 60, den: 1 },
} as const satisfies Readonly<Record<string, Rational>>;

export type FrameRateLabel = keyof typeof FRAME_RATES;

export type Rounding = 'floor' | 'round' | 'ceil';

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    [x, y] = [y, x % y];
  }
  return x;
}

/** Creates a reduced rational. Throws on non-positive or non-integer parts (programming error). */
export function rational(num: number, den: number): Rational {
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || num <= 0 || den <= 0) {
    throw new RangeError(`Invalid rational ${String(num)}/${String(den)}`);
  }
  const divisor = gcd(BigInt(num), BigInt(den));
  return { num: Number(BigInt(num) / divisor), den: Number(BigInt(den) / divisor) };
}

export function rationalEquals(a: Rational, b: Rational): boolean {
  return BigInt(a.num) * BigInt(b.den) === BigInt(b.num) * BigInt(a.den);
}

/** Integer division of n/d (d > 0) with explicit rounding. Exact for any size via BigInt. */
function divide(n: bigint, d: bigint, rounding: Rounding): bigint {
  const quotient = n / d; // truncates toward zero
  const remainder = n % d;
  if (remainder === 0n) {
    return quotient;
  }
  const floor = n < 0n ? quotient - 1n : quotient;
  switch (rounding) {
    case 'floor':
      return floor;
    case 'ceil':
      return floor + 1n;
    case 'round': {
      // Half rounds up (towards +infinity), consistently for negatives too.
      const twiceRemainder = 2n * (n - floor * d);
      return twiceRemainder >= d ? floor + 1n : floor;
    }
  }
}

function bigintToFrames(value: bigint): Frames {
  if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError('Frame count exceeds safe integer range');
  }
  return toFrames(Number(value));
}

/** Converts a frame count between rates exactly, e.g. source frames (25 fps) → sequence (29.97). */
export function convertFrames(
  frames: Frames,
  from: Rational,
  to: Rational,
  rounding: Rounding,
): Frames {
  // seconds = frames * from.den / from.num ; result = seconds * to.num / to.den
  const n = BigInt(frames) * BigInt(from.den) * BigInt(to.num);
  const d = BigInt(from.num) * BigInt(to.den);
  return bigintToFrames(divide(n, d, rounding));
}

/** Exact integer microseconds (e.g. `durationUs`, beat times) → frames, with explicit rounding. */
export function microsToFrames(micros: number, rate: Rational, rounding: Rounding): Frames {
  if (!Number.isSafeInteger(micros)) {
    throw new RangeError(`Microseconds must be a safe integer, got ${String(micros)}`);
  }
  const n = BigInt(micros) * BigInt(rate.num);
  const d = BigInt(rate.den) * 1_000_000n;
  return bigintToFrames(divide(n, d, rounding));
}

/** Edge-only: seconds as a float (for HTMLVideoElement.currentTime, FFmpeg -ss, etc.). */
export function framesToSeconds(frames: Frames, rate: Rational): number {
  return (frames * rate.den) / rate.num;
}

/**
 * Edge-only: float seconds → frames. A tiny tolerance absorbs float noise so that e.g.
 * framesToSeconds(30, 29.97) round-trips to exactly 30 with 'floor'.
 */
export function secondsToFrames(seconds: number, rate: Rational, rounding: Rounding): Frames {
  if (!Number.isFinite(seconds)) {
    throw new RangeError(`Seconds must be finite, got ${String(seconds)}`);
  }
  const exact = (seconds * rate.num) / rate.den;
  const EPSILON = 1e-6;
  switch (rounding) {
    case 'floor':
      return toFrames(Math.floor(exact + EPSILON));
    case 'ceil':
      return toFrames(Math.ceil(exact - EPSILON));
    case 'round':
      return toFrames(Math.round(exact));
  }
}

/** Nominal integer frames-per-second used for timecode labels (29.97 → 30). */
export function nominalFps(rate: Rational): number {
  return Math.round(rate.num / rate.den);
}

/** Drop-frame timecode applies to 29.97 and 59.94 (and their multiples of 30000/1001). */
export function isDropFrameRate(rate: Rational): boolean {
  return rate.den === 1001 && rate.num % 30000 === 0;
}

function pad(value: number, width: number): string {
  return value.toString().padStart(width, '0');
}

/**
 * Formats a timecode. Drop-frame rates use `;` before frames (HH:MM:SS;FF), others `:`.
 * Drop-frame skips frame numbers 0 and 1 (or 0–3 at 59.94) at the start of every minute except
 * each tenth minute, so the label tracks wall-clock time.
 */
export function formatTimecode(frames: Frames, rate: Rational): string {
  const sign = frames < 0 ? '-' : '';
  let count = Math.abs(frames);
  const fps = nominalFps(rate);

  const dropFrame = isDropFrameRate(rate);
  if (dropFrame) {
    const dropPerMinute = Math.round(fps / 15); // 2 at 29.97, 4 at 59.94
    const framesPerMinute = fps * 60 - dropPerMinute;
    const framesPer10Minutes = framesPerMinute * 10 + dropPerMinute;
    const tens = Math.floor(count / framesPer10Minutes);
    const rest = count % framesPer10Minutes;
    const extraMinutes =
      rest > dropPerMinute ? Math.floor((rest - dropPerMinute) / framesPerMinute) : 0;
    count += dropPerMinute * 9 * tens + dropPerMinute * extraMinutes;
  }

  const ff = count % fps;
  const totalSeconds = Math.floor(count / fps);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);
  const separator = dropFrame ? ';' : ':';
  return `${sign}${pad(hh, 2)}:${pad(mm, 2)}:${pad(ss, 2)}${separator}${pad(ff, fps > 99 ? 3 : 2)}`;
}
