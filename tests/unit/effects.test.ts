import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { Effect } from '../../src/shared/model/timeline';
import {
  effectState,
  effectsFrom,
  effectsUntil,
  NO_EFFECT,
} from '../../src/shared/timeline/effects';

const effect = (kind: Effect['kind'], at: number, duration: number, amount = 1): Effect => ({
  kind,
  at: toFrames(at),
  duration: toFrames(duration),
  amount,
});

describe('reel effects', () => {
  it('only act inside their own time', () => {
    const punch = [effect('zoomPunch', 10, 12)];
    expect(effectState(punch, 9)).toEqual(NO_EFFECT);
    expect(effectState(punch, 22)).toEqual(NO_EFFECT);
    expect(effectState(undefined, 10)).toEqual(NO_EFFECT);
  });

  it('zoom punch snaps in and eases back; flash and blur fade out', () => {
    const punch = [effect('zoomPunch', 0, 12)];
    expect(effectState(punch, 0).scale).toBeGreaterThan(1.2);
    expect(effectState(punch, 11).scale).toBeLessThan(1.01);
    expect(effectState([effect('flash', 0, 8, 0.9)], 0).flash).toBeGreaterThan(0.7);
    expect(effectState([effect('flash', 0, 8, 0.9)], 7).flash).toBeLessThan(0.01);
    expect(effectState([effect('blurIn', 0, 15)], 0).blur).toBeGreaterThan(0.015);
  });

  it('shake moves the picture the same way every time, zoomed so edges never show', () => {
    const shake = [effect('shake', 0, 15)];
    const a = effectState(shake, 3);
    expect(effectState(shake, 3)).toEqual(a);
    expect(Math.abs(a.x) + Math.abs(a.y)).toBeGreaterThan(0);
    expect(Math.abs(a.x)).toBeLessThan(a.scale - 1); // the zoom covers the offset
  });

  it('follow the clip when its head moves, and drop when cut off', () => {
    const effects = [effect('flash', 0, 5), effect('zoomPunch', 20, 10)];
    expect(effectsFrom(effects, 10)).toEqual([effect('zoomPunch', 10, 10)]);
    expect(effectsFrom(effects, -5)).toEqual([effect('flash', 5, 5), effect('zoomPunch', 25, 10)]);
    expect(effectsUntil(effects, 15)).toEqual([effect('flash', 0, 5)]);
    expect(effectsUntil(effects, 0)).toBeUndefined();
  });
});
