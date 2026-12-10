import { describe, expect, it } from 'vitest';

import { analyseBeats, BEAT_SAMPLE_RATE } from '../../src/main/media/beats';
import { cutsOnBeat } from '../../src/shared/model/rhythm';

/** A click track: short decaying 1 kHz bursts at `bpm`, starting at `offset` seconds. */
function clicks(bpm: number, seconds: number, offset = 0.5, accentEvery = 0): Float32Array {
  const samples = new Float32Array(Math.round(seconds * BEAT_SAMPLE_RATE));
  const period = 60 / bpm;
  for (let beat = 0, time = offset; time < seconds - 0.05; beat++, time += period) {
    const start = Math.round(time * BEAT_SAMPLE_RATE);
    const loud = accentEvery > 0 && beat % accentEvery === 0 ? 1 : 0.7;
    for (let i = 0; i < 0.03 * BEAT_SAMPLE_RATE; i++) {
      samples[start + i] =
        loud * Math.sin((2 * Math.PI * 1000 * i) / BEAT_SAMPLE_RATE) * Math.exp(-i / 60);
    }
  }
  return samples;
}

describe('beat tracker', () => {
  for (const bpm of [90, 100, 120, 128, 140]) {
    it(`finds ${String(bpm)} BPM within 1 BPM and beats within 20 ms`, () => {
      const result = analyseBeats(clicks(bpm, 30, 0.5, 4));
      expect(Math.abs((result.bpm ?? 0) - bpm)).toBeLessThanOrEqual(1);
      const period = 60 / bpm;
      const expected = (time: number): number => 0.5 + Math.round((time - 0.5) / period) * period;
      const errors = result.beats
        .filter((t) => t > 2 && t < 28)
        .map((t) => Math.abs(t - expected(t)));
      expect(errors.length).toBeGreaterThan(20);
      expect(Math.max(...errors)).toBeLessThan(0.02);
      expect(result.confidence).toBeGreaterThan(0.3);
    });
  }

  it('reports no tempo for noise without a beat (rather than inventing one)', () => {
    let seed = 3;
    const noise = new Float32Array(20 * BEAT_SAMPLE_RATE).map(() => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return 0.5 * (seed / 1073741824 - 1);
    });
    const result = analyseBeats(noise);
    expect(result.bpm).toBeNull();
    expect(result.beats).toEqual([]);
    expect(result.confidence).toBeLessThan(0.4);
  });

  it('reports no tempo for silence or very short audio', () => {
    expect(analyseBeats(new Float32Array(BEAT_SAMPLE_RATE * 10)).bpm).toBeNull();
    expect(analyseBeats(clicks(120, 1.5)).bpm).toBeNull();
  });
});

/** A synthetic groove: kick on 1 and 3, snare on 2 and 4, hi-hat on every eighth, plus noise. */
function groove(bpm: number, seconds: number): Float32Array {
  const rate = BEAT_SAMPLE_RATE;
  const samples = new Float32Array(Math.round(seconds * rate));
  let seed = 7;
  const noise = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 1073741824 - 1;
  };
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.05 * noise();
  }
  const quarter = 60 / bpm;
  const hit = (time: number, length: number, voice: (i: number) => number): void => {
    const start = Math.round(time * rate);
    for (let i = 0; i < length * rate && start + i < samples.length; i++) {
      samples[start + i] = (samples[start + i] ?? 0) + voice(i);
    }
  };
  for (let beat = 0; beat * quarter < seconds - 0.3; beat++) {
    const time = 0.25 + beat * quarter;
    if (beat % 2 === 0) {
      hit(time, 0.15, (i) => 0.9 * Math.sin((2 * Math.PI * 60 * i) / rate) * Math.exp(-i / 800));
    } else {
      hit(time, 0.12, (i) => 0.6 * noise() * Math.exp(-i / 500));
    }
    for (const eighth of [0, 0.5]) {
      hit(time + eighth * quarter, 0.03, (i) => 0.25 * noise() * Math.exp(-i / 80));
    }
  }
  return samples;
}

describe('beat tracker on a groove', () => {
  for (const bpm of [92, 105, 124]) {
    it(`finds ${String(bpm)} BPM (not double or half) with beats on the kicks and snares`, () => {
      const result = analyseBeats(groove(bpm, 30));
      expect(Math.abs((result.bpm ?? 0) - bpm)).toBeLessThanOrEqual(1);
      const quarter = 60 / bpm;
      const errors = result.beats
        .filter((t) => t > 2 && t < 28)
        .map((t) => Math.abs(t - (0.25 + Math.round((t - 0.25) / quarter) * quarter)));
      expect(Math.max(...errors)).toBeLessThan(0.025);
    });
  }
});

describe('cuts on the beat', () => {
  const beatsUs = [0, 500_000, 1_000_000, 1_500_000, 2_000_000];

  it('counts cuts within 40 ms (or half a frame) of a beat', () => {
    expect(cutsOnBeat([0.51, 1.02, 1.3], beatsUs, 1 / 25)).toBeCloseTo(2 / 3);
    expect(cutsOnBeat([0.45], beatsUs, 1 / 25)).toBe(0); // 50 ms off
    // At a low frame rate the tolerance widens to half a frame (62.5 ms at 8 fps).
    expect(cutsOnBeat([0.45], beatsUs, 1 / 8)).toBe(1);
  });

  it('is unknown without cuts or beats', () => {
    expect(cutsOnBeat([], beatsUs, 1 / 25)).toBeNull();
    expect(cutsOnBeat([1], [], 1 / 25)).toBeNull();
  });
});
