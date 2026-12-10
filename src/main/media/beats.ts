/**
 * Beat tracking (ADR-0008), pure TypeScript — FFmpeg has no beat detection. Mono PCM in, tempo
 * and beat times out:
 *   1. Onset strength: spectral flux of a log-magnitude STFT (how much new sound arrives).
 *   2. Tempo: autocorrelation of the onset envelope, weighted towards common tempos.
 *   3. Beats: dynamic programming that puts beats on strong onsets at a steady spacing
 *      (after D. Ellis, "Beat Tracking by Dynamic Programming", 2007).
 * Runs in a worker thread in the app (beat-worker.ts); unit-tested directly.
 */

/** Sample rate the audio is decoded at for analysis (enough for rhythm, cheap to process). */
export const BEAT_SAMPLE_RATE = 11_025;
const WINDOW = 1024;
const HOP = 256;
const MIN_BPM = 60;
const MAX_BPM = 200;
/** Tempo prior: log-normal around 120 BPM, about one octave wide. */
const PRIOR_BPM = 120;
const PRIOR_OCTAVES = 1;
/** How strongly the beat tracker prefers steady spacing over loud onsets. */
const TIGHTNESS = 100;
/**
 * Peakiness = the chosen tempo's autocorrelation ÷ the average over all tempos. Measured: forest
 * ambience 1.3–1.4, white noise 2.8, drum grooves 7–9, click tracks ~10. Below this there's no
 * steady beat to report (better "none" than a made-up tempo).
 */
export const MIN_PEAKINESS = 3.5;

export interface BeatAnalysis {
  /** Null when there isn't enough rhythmic sound to measure. */
  readonly bpm: number | null;
  /** Beat times in seconds from the start of the audio. */
  readonly beats: readonly number[];
  /** 0–1: how clearly the envelope repeats at the chosen tempo. */
  readonly confidence: number;
}

/** In-place iterative radix-2 FFT (length must be a power of two). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] ?? 0, re[i] ?? 0];
      [im[i], im[j]] = [im[j] ?? 0, im[i] ?? 0];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < size / 2; k++) {
        const a = start + k;
        const b = a + size / 2;
        const tr = (re[b] ?? 0) * cr - (im[b] ?? 0) * ci;
        const ti = (re[b] ?? 0) * ci + (im[b] ?? 0) * cr;
        re[b] = (re[a] ?? 0) - tr;
        im[b] = (im[a] ?? 0) - ti;
        re[a] = (re[a] ?? 0) + tr;
        im[a] = (im[a] ?? 0) + ti;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
}

/** Onset strength per hop: positive spectral flux of log magnitudes, mean-removed. */
export function onsetEnvelope(samples: Float32Array): Float64Array {
  const frames = Math.max(0, Math.floor((samples.length - WINDOW) / HOP) + 1);
  const hann = new Float64Array(WINDOW);
  for (let i = 0; i < WINDOW; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW);
  }
  const bins = WINDOW / 2 + 1;
  let previous = new Float64Array(bins);
  const flux = new Float64Array(frames);
  const re = new Float64Array(WINDOW);
  const im = new Float64Array(WINDOW);
  for (let frame = 0; frame < frames; frame++) {
    const offset = frame * HOP;
    for (let i = 0; i < WINDOW; i++) {
      re[i] = (samples[offset + i] ?? 0) * (hann[i] ?? 0);
      im[i] = 0;
    }
    fft(re, im);
    const current = new Float64Array(bins);
    let sum = 0;
    for (let k = 0; k < bins; k++) {
      const magnitude = Math.hypot(re[k] ?? 0, im[k] ?? 0);
      const value = Math.log1p(100 * magnitude);
      current[k] = value;
      if (frame > 0) {
        sum += Math.max(0, value - (previous[k] ?? 0));
      }
    }
    flux[frame] = sum;
    previous = current;
  }
  // Remove the slowly varying level (≈1 s moving average), keep what rises above it.
  const span = Math.round(BEAT_SAMPLE_RATE / HOP);
  const out = new Float64Array(frames);
  let running = 0;
  for (let i = 0; i < frames; i++) {
    running += flux[i] ?? 0;
    if (i >= span) {
      running -= flux[i - span] ?? 0;
    }
    const mean = running / Math.min(i + 1, span);
    out[i] = Math.max(0, (flux[i] ?? 0) - mean);
  }
  let deviation = 0;
  for (const value of out) {
    deviation += value * value;
  }
  deviation = Math.sqrt(deviation / Math.max(1, frames));
  if (deviation > 0) {
    for (let i = 0; i < frames; i++) {
      out[i] = (out[i] ?? 0) / deviation;
    }
  }
  return out;
}

/** Onset envelope frames per second. */
const FRAME_RATE = BEAT_SAMPLE_RATE / HOP;

export function frameToSeconds(frame: number): number {
  // A frame's window starts at frame × HOP. Flux between Hann-windowed frames peaks when an onset
  // is about three-quarters of the way into the window (where the window rises fastest), so
  // that is where the onset is: measured on click tracks, the centre was 24.5 ms early.
  return (frame * HOP + (3 * WINDOW) / 4) / BEAT_SAMPLE_RATE;
}

/** Tempo period in envelope frames (fractional), and how clearly it repeats (peakiness). */
export function estimatePeriod(
  envelope: Float64Array,
): { period: number; peakiness: number } | null {
  const shortest = Math.floor((60 * FRAME_RATE) / MAX_BPM);
  const longest = Math.ceil((60 * FRAME_RATE) / MIN_BPM);
  if (envelope.length < longest * 4) {
    return null;
  }
  const correlation = (lag: number): number => {
    let sum = 0;
    for (let i = lag; i < envelope.length; i++) {
      sum += (envelope[i] ?? 0) * (envelope[i - lag] ?? 0);
    }
    return sum / (envelope.length - lag);
  };
  const zero = correlation(0);
  if (zero <= 0) {
    return null;
  }
  const scores: number[] = [];
  let total = 0;
  let counted = 0;
  let bestLag = shortest;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let lag = shortest - 1; lag <= longest + 1; lag++) {
    const bpm = (60 * FRAME_RATE) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / PRIOR_BPM) / PRIOR_OCTAVES) ** 2);
    const raw = correlation(lag);
    const score = raw * prior;
    scores[lag] = score;
    if (lag >= shortest && lag <= longest) {
      total += raw;
      counted++;
    }
    if (lag >= shortest && lag <= longest && score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  // Parabolic interpolation around the peak for a fractional period.
  const before = scores[bestLag - 1] ?? bestScore;
  const after = scores[bestLag + 1] ?? bestScore;
  const curvature = before - 2 * bestScore + after;
  const shift = curvature < 0 ? (0.5 * (before - after)) / curvature : 0;
  const mean = total / Math.max(1, counted);
  const peakiness = mean > 0 ? correlation(bestLag) / mean : 0;
  return { period: bestLag + Math.max(-0.5, Math.min(0.5, shift)), peakiness };
}

/** Beat frames by dynamic programming (Ellis 2007). */
export function trackBeats(envelope: Float64Array, period: number): number[] {
  const count = envelope.length;
  const score = new Float64Array(count);
  const backlink = new Int32Array(count).fill(-1);
  const earliest = Math.round(2 * period);
  const latest = Math.max(1, Math.round(period / 2));
  for (let t = 0; t < count; t++) {
    let best = Number.NEGATIVE_INFINITY;
    let link = -1;
    for (let previous = t - earliest; previous <= t - latest; previous++) {
      if (previous < 0) {
        continue;
      }
      const transition = -TIGHTNESS * Math.log((t - previous) / period) ** 2;
      const candidate = (score[previous] ?? 0) + transition;
      if (candidate > best) {
        best = candidate;
        link = previous;
      }
    }
    score[t] = (envelope[t] ?? 0) + (link === -1 ? 0 : Math.max(0, best));
    backlink[t] = link === -1 || best <= 0 ? -1 : link;
  }
  // Start from the best-scoring frame within the last period, then follow the links back.
  let end = Math.max(0, count - 1);
  for (let t = Math.max(0, count - Math.ceil(period)); t < count; t++) {
    if ((score[t] ?? 0) > (score[end] ?? 0)) {
      end = t;
    }
  }
  const beats: number[] = [];
  for (let t = end; t >= 0; t = backlink[t] ?? -1) {
    beats.push(t);
  }
  return beats.reverse();
}

/** Refines a beat frame to a fractional position on its local onset peak. */
function refine(envelope: Float64Array, frame: number): number {
  let peak = frame;
  for (let t = frame - 2; t <= frame + 2; t++) {
    if ((envelope[t] ?? -1) > (envelope[peak] ?? -1)) {
      peak = t;
    }
  }
  const before = envelope[peak - 1] ?? 0;
  const at = envelope[peak] ?? 0;
  const after = envelope[peak + 1] ?? 0;
  const curvature = before - 2 * at + after;
  return curvature < 0
    ? peak + Math.max(-0.5, Math.min(0.5, (0.5 * (before - after)) / curvature))
    : peak;
}

export function analyseBeats(samples: Float32Array): BeatAnalysis {
  const envelope = onsetEnvelope(samples);
  const estimate = estimatePeriod(envelope);
  if (estimate === null) {
    return { bpm: null, beats: [], confidence: 0 };
  }
  // 0 at "noise-like" (1.5), 1 at a clear groove (7.5 and above).
  const confidence = Number(Math.min(1, Math.max(0, (estimate.peakiness - 1.5) / 6)).toFixed(3));
  if (estimate.peakiness < MIN_PEAKINESS) {
    return { bpm: null, beats: [], confidence };
  }
  const beats = trackBeats(envelope, estimate.period).map((frame) =>
    Number(frameToSeconds(refine(envelope, frame)).toFixed(4)),
  );
  // Tempo from the beat spacing itself (median), which is steadier than the raw period.
  const gaps = beats
    .slice(1)
    .map((time, index) => time - (beats[index] ?? 0))
    .sort((a, b) => a - b);
  const gap = gaps[Math.floor(gaps.length / 2)] ?? estimate.period / FRAME_RATE;
  return {
    bpm: gap > 0 ? Number((60 / gap).toFixed(2)) : null,
    beats,
    confidence,
  };
}
