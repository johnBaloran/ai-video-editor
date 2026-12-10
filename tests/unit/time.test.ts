import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import {
  microsToFrames,
  convertFrames,
  FRAME_RATES,
  formatTimecode,
  framesToSeconds,
  isDropFrameRate,
  nominalFps,
  rational,
  rationalEquals,
  secondsToFrames,
} from '../../src/shared/time';
import type { Rational } from '../../src/shared/time';

const ALL_RATES = Object.entries(FRAME_RATES);
const f = toFrames;

describe('rational', () => {
  it('reduces to lowest terms', () => {
    expect(rational(60000, 2002)).toEqual({ num: 30000, den: 1001 });
    expect(rational(50, 2)).toEqual({ num: 25, den: 1 });
  });

  it('rejects zero, negative and fractional parts', () => {
    expect(() => rational(0, 1)).toThrow(RangeError);
    expect(() => rational(30, 0)).toThrow(RangeError);
    expect(() => rational(-30, 1)).toThrow(RangeError);
    expect(() => rational(29.97, 1)).toThrow(RangeError);
  });

  it('compares by value', () => {
    expect(rationalEquals({ num: 60, den: 2 }, { num: 30, den: 1 })).toBe(true);
    expect(rationalEquals(FRAME_RATES['29.97'], FRAME_RATES['30'])).toBe(false);
  });
});

describe('convertFrames', () => {
  it('is the identity for equal rates', () => {
    for (const [, rate] of ALL_RATES) {
      expect(convertFrames(f(123_457), rate, rate, 'floor')).toBe(123_457);
    }
  });

  it('round-trips through a higher rate exactly at every supported rate', () => {
    const highest: Rational = { num: 60, den: 1 };
    for (const [label, rate] of ALL_RATES) {
      for (const frames of [0, 1, 2, 999, 86_399, 24 * 60 * 60 * 30]) {
        const up = convertFrames(f(frames), rate, highest, 'floor');
        const back = convertFrames(up, highest, rate, 'floor');
        // Going up then down can only lose to rounding when the rates aren't multiples.
        expect(Math.abs(back - frames), `${label} @ ${String(frames)}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('converts 29.97 ↔ 59.94 exactly (2×)', () => {
    expect(convertFrames(f(1_000), FRAME_RATES['29.97'], FRAME_RATES['59.94'], 'floor')).toBe(
      2_000,
    );
    expect(convertFrames(f(2_001), FRAME_RATES['59.94'], FRAME_RATES['29.97'], 'floor')).toBe(
      1_000,
    );
    expect(convertFrames(f(2_001), FRAME_RATES['59.94'], FRAME_RATES['29.97'], 'ceil')).toBe(1_001);
  });

  it('converts 25 → 29.97 with explicit rounding', () => {
    // 1 frame at 25 fps = 0.04 s = 1.1988 frames at 29.97
    expect(convertFrames(f(1), FRAME_RATES['25'], FRAME_RATES['29.97'], 'floor')).toBe(1);
    expect(convertFrames(f(1), FRAME_RATES['25'], FRAME_RATES['29.97'], 'round')).toBe(1);
    expect(convertFrames(f(1), FRAME_RATES['25'], FRAME_RATES['29.97'], 'ceil')).toBe(2);
  });

  it('is exact over multi-hour durations (no float drift)', () => {
    // 10 hours at 23.976 → 24: the frame count is identical (same frames, different clock).
    const tenHours = f(10 * 60 * 60 * 24);
    const seconds = convertFrames(tenHours, FRAME_RATES['23.976'], { num: 1, den: 1 }, 'floor');
    expect(seconds).toBe(36_036); // 864000 * 1001 / 24000
  });

  it('rounds negatives consistently', () => {
    expect(convertFrames(f(-1), FRAME_RATES['25'], FRAME_RATES['29.97'], 'floor')).toBe(-2);
    expect(convertFrames(f(-1), FRAME_RATES['25'], FRAME_RATES['29.97'], 'ceil')).toBe(-1);
  });
});

describe('seconds at the edges', () => {
  it('round-trips frames → seconds → frames at every rate', () => {
    for (const [label, rate] of ALL_RATES) {
      for (const frames of [0, 1, 29, 30, 1_799, 1_800, 107_892, 5_000_000]) {
        const seconds = framesToSeconds(f(frames), rate);
        expect(secondsToFrames(seconds, rate, 'floor'), `${label} @ ${String(frames)}`).toBe(
          frames,
        );
        expect(secondsToFrames(seconds, rate, 'round')).toBe(frames);
        expect(secondsToFrames(seconds, rate, 'ceil')).toBe(frames);
      }
    }
  });

  it('rejects non-finite seconds', () => {
    expect(() => secondsToFrames(Number.NaN, FRAME_RATES['25'], 'floor')).toThrow(RangeError);
  });
});

describe('timecode', () => {
  it('knows which rates are drop-frame', () => {
    expect(isDropFrameRate(FRAME_RATES['29.97'])).toBe(true);
    expect(isDropFrameRate(FRAME_RATES['59.94'])).toBe(true);
    expect(isDropFrameRate(FRAME_RATES['23.976'])).toBe(false);
    expect(isDropFrameRate(FRAME_RATES['30'])).toBe(false);
    expect(nominalFps(FRAME_RATES['23.976'])).toBe(24);
  });

  it('formats non-drop timecode', () => {
    expect(formatTimecode(f(0), FRAME_RATES['25'])).toBe('00:00:00:00');
    expect(formatTimecode(f(90_000), FRAME_RATES['25'])).toBe('01:00:00:00');
    expect(formatTimecode(f(86_399), FRAME_RATES['24'])).toBe('00:59:59:23');
    // 23.976 uses 24-frame labels: one "timecode hour" = 86400 frames
    expect(formatTimecode(f(86_400), FRAME_RATES['23.976'])).toBe('01:00:00:00');
    expect(formatTimecode(f(-25), FRAME_RATES['25'])).toBe('-00:00:01:00');
  });

  it('formats 29.97 drop-frame timecode', () => {
    const rate = FRAME_RATES['29.97'];
    expect(formatTimecode(f(1_799), rate)).toBe('00:00:59;29');
    expect(formatTimecode(f(1_800), rate)).toBe('00:01:00;02'); // ;00 and ;01 skipped
    expect(formatTimecode(f(17_981), rate)).toBe('00:09:59;29');
    expect(formatTimecode(f(17_982), rate)).toBe('00:10:00;00'); // tenth minute not dropped
    expect(formatTimecode(f(107_892), rate)).toBe('01:00:00;00'); // DF hour matches wall clock
  });

  it('formats 59.94 drop-frame timecode', () => {
    const rate = FRAME_RATES['59.94'];
    expect(formatTimecode(f(3_599), rate)).toBe('00:00:59;59');
    expect(formatTimecode(f(3_600), rate)).toBe('00:01:00;04');
    expect(formatTimecode(f(215_784), rate)).toBe('01:00:00;00');
  });
});

describe('microsToFrames', () => {
  it('converts exactly with explicit rounding', () => {
    const ntsc = { num: 30000, den: 1001 };
    expect(microsToFrames(1_001_000, ntsc, 'round')).toBe(30);
    expect(microsToFrames(1_000_000, ntsc, 'floor')).toBe(29);
    expect(microsToFrames(1_000_000, ntsc, 'round')).toBe(30);
    expect(microsToFrames(20_000, { num: 25, den: 1 }, 'round')).toBe(1); // half a frame rounds up
    expect(() => microsToFrames(0.5, ntsc, 'round')).toThrow(RangeError);
  });
});
