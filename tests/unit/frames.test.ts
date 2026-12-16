import { describe, expect, it } from 'vitest';

import { framesToShow } from '../../src/main/ai/frames';

describe('frames to show Claude', () => {
  it('spreads frames evenly, away from the very first and last', () => {
    expect(framesToShow(300, undefined, 3)).toEqual([50, 150, 250]);
    expect(framesToShow(300, undefined, undefined)).toHaveLength(6);
    expect(framesToShow(2, undefined, 6)).toEqual([0, 1]); // never more frames than the clip has
  });

  it('keeps asked-for frames inside the clip, in order, once each', () => {
    expect(framesToShow(100, [90, 10, 500, 10], undefined)).toEqual([10, 90, 99]);
  });
});
