import { describe, expect, it } from 'vitest';

import { isFrames, toFrames } from '../../src/shared/brand';

describe('Frames brand', () => {
  it('accepts safe integers including 0 and negatives (offsets)', () => {
    expect(toFrames(0)).toBe(0);
    expect(toFrames(86_400 * 60)).toBe(5_184_000);
    expect(toFrames(-12)).toBe(-12);
  });

  it('normalises negative zero', () => {
    expect(Object.is(toFrames(-0), 0)).toBe(true);
  });

  it('rejects fractional, non-finite and unsafe values', () => {
    for (const bad of [0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => toFrames(bad)).toThrow(RangeError);
      expect(isFrames(bad)).toBe(false);
    }
  });

  it('isFrames rejects non-numbers', () => {
    expect(isFrames('10')).toBe(false);
    expect(isFrames(null)).toBe(false);
    expect(isFrames(undefined)).toBe(false);
  });
});
