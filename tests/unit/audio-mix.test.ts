import { describe, expect, it } from 'vitest';

import { denoiseArgs } from '../../src/main/media/derive';
import { toFrames } from '../../src/shared/brand';
import { NEUTRAL_AUDIO } from '../../src/shared/model/timeline';
import type { AudioParams } from '../../src/shared/model/timeline';
import {
  audioFrom,
  audioUntil,
  clipGain,
  dbToGain,
  isNeutralAudio,
  keyDb,
} from '../../src/shared/timeline/audio-mix';

const mix = (changes: Partial<AudioParams>): AudioParams => ({ ...NEUTRAL_AUDIO, ...changes });
const key = (
  frame: number,
  gainDb: number,
): { frame: ReturnType<typeof toFrames>; gainDb: number } => ({
  frame: toFrames(frame),
  gainDb,
});

describe('sound mix', () => {
  it('turns dB into gain (and −60 dB into silence)', () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3);
    expect(dbToGain(-60)).toBe(0);
    expect(clipGain(undefined, 10, 100)).toBe(1);
    expect(clipGain(mix({ gainDb: 6 }), 10, 100)).toBeCloseTo(1.995, 3);
  });

  it('fades in from silence and out to silence, equal-power', () => {
    const faded = mix({ fadeIn: toFrames(10), fadeOut: toFrames(10) });
    expect(clipGain(faded, 0, 100)).toBeLessThan(0.1);
    expect(clipGain(faded, 50, 100)).toBe(1);
    expect(clipGain(faded, 99, 100)).toBeLessThan(0.1);
    // Half way through the fade the level is about -3 dB (equal power), not -6 dB.
    expect(clipGain(faded, 4.5, 100)).toBeCloseTo(Math.SQRT1_2, 2);
  });

  it('follows level keyframes, linear in dB, held outside them', () => {
    const keyed = mix({ keys: [key(10, 0), key(30, -20)] });
    expect(keyDb(keyed, 0)).toBe(0);
    expect(keyDb(keyed, 20)).toBe(-10);
    expect(keyDb(keyed, 50)).toBe(-20);
  });

  it('splits a mix: fade in stays at the head, fade out at the tail, keys follow', () => {
    const whole = mix({
      fadeIn: toFrames(10),
      fadeOut: toFrames(12),
      keys: [key(0, 0), key(40, -12)],
    });
    const left = audioUntil(whole, 20, true);
    expect(left?.fadeIn).toBe(10);
    expect(left?.fadeOut).toBe(0);
    const right = audioFrom(whole, 20, true);
    expect(right?.fadeIn).toBe(0);
    expect(right?.fadeOut).toBe(12);
    expect(right?.keys).toEqual([key(0, -6), key(20, -12)]);
    // A trim of the head (not a cut inside) keeps the fade in.
    expect(audioFrom(whole, 5, false)?.fadeIn).toBe(10);
  });

  it('knows when a mix does nothing', () => {
    expect(isNeutralAudio(NEUTRAL_AUDIO)).toBe(true);
    expect(isNeutralAudio(mix({ denoise: true }))).toBe(false);
  });

  it('builds the noise-reduction command (sound only, the same filter export will use)', () => {
    expect(denoiseArgs('/in.mov', '/out.m4a')).toEqual([
      '-i',
      '/in.mov',
      '-vn',
      '-af',
      'afftdn=nr=12:nf=-30:tn=1',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-y',
      '/out.m4a',
    ]);
  });
});
