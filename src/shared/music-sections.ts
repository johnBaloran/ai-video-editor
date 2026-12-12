/**
 * Sections of a song from how loud it is over time: quiet stretches, rises, the loudest parts
 * (the drop), breaks and the ending — for fitting a montage to the music. Pure; boundaries land on
 * beats when they're known.
 */

export const ENERGY_STEP_MS = 500;
/** Sections shorter than this merge into a neighbour. */
const MIN_SECTION_S = 4;

export type SectionLabel = 'intro' | 'build' | 'drop' | 'break' | 'verse' | 'outro';

export interface MusicSection {
  /** Seconds. */
  readonly from: number;
  readonly to: number;
  readonly label: SectionLabel;
  /** 0 (quietest part of the song) – 1 (loudest). */
  readonly energy: number;
}

/** Loudness (dBFS, RMS) of each 0.5 s of mono samples, rounded to 0.1 dB. */
export function energyEnvelope(samples: Float32Array, sampleRate: number): number[] {
  const step = Math.max(1, Math.round((sampleRate * ENERGY_STEP_MS) / 1000));
  const out: number[] = [];
  for (let start = 0; start < samples.length; start += step) {
    let sum = 0;
    const end = Math.min(samples.length, start + step);
    for (let i = start; i < end; i++) {
      const value = samples[i] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    out.push(Math.round(Math.max(-90, 20 * Math.log10(rms + 1e-9)) * 10) / 10);
  }
  return out;
}

function percentile(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))] ?? 0;
}

/** The song in sections. `beats` (seconds) snap the boundaries. */
export function musicSections(
  energyDb: readonly number[],
  beats: readonly number[] = [],
): MusicSection[] {
  const step = ENERGY_STEP_MS / 1000;
  if (energyDb.length === 0) {
    return [];
  }
  // Smooth over ~2 s, then place each moment between the song's quiet (10th) and loud (90th) levels.
  const radius = Math.round(1 / step);
  const smooth = energyDb.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(energyDb.length - 1, i + radius); j++) {
      sum += energyDb[j] ?? 0;
      n++;
    }
    return sum / n;
  });
  const sorted = [...smooth].sort((a, b) => a - b);
  const low = percentile(sorted, 0.1);
  const high = percentile(sorted, 0.9);
  const level = smooth.map((value) =>
    high - low < 1 ? 0.5 : Math.min(1, Math.max(0, (value - low) / (high - low))),
  );
  const band = (value: number): number => (value < 0.35 ? 0 : value < 0.7 ? 1 : 2);

  // Runs of the same band, then short runs merged into the previous one.
  const runs: { from: number; to: number; band: number }[] = [];
  level.forEach((value, i) => {
    const last = runs.at(-1);
    if (last?.band === band(value)) {
      last.to = i + 1;
    } else {
      runs.push({ from: i, to: i + 1, band: band(value) });
    }
  });
  const minSteps = Math.round(MIN_SECTION_S / step);
  const merged: { from: number; to: number; band: number }[] = [];
  for (const run of runs) {
    const last = merged.at(-1);
    if (last !== undefined && (run.to - run.from < minSteps || last.band === run.band)) {
      last.to = run.to; // too short to be its own section, or more of the same
    } else {
      merged.push({ ...run });
    }
  }
  const snap = (seconds: number): number => {
    let best: number | null = null;
    for (const beat of beats) {
      if (best === null || Math.abs(beat - seconds) < Math.abs(best - seconds)) {
        best = beat;
      }
    }
    return best !== null && Math.abs(best - seconds) <= 0.5 ? best : seconds;
  };
  const loudest = Math.max(...merged.map((run) => run.band));
  return merged.map((run, i) => {
    const energy =
      level.slice(run.from, run.to).reduce((a, b) => a + b, 0) / Math.max(1, run.to - run.from);
    const previous = merged[i - 1];
    const next = merged[i + 1];
    const label: SectionLabel =
      run.band === loudest && loudest > 0
        ? 'drop'
        : i === 0
          ? 'intro'
          : i === merged.length - 1 && run.band < loudest
            ? 'outro'
            : previous !== undefined && previous.band > run.band && run.band === 0
              ? 'break' // the music drops out after a loud part
              : next !== undefined && next.band > run.band
                ? 'build'
                : 'verse';
    return {
      from: i === 0 ? 0 : Number(snap(run.from * step).toFixed(2)),
      to:
        i === merged.length - 1
          ? Number((run.to * step).toFixed(2))
          : Number(snap(run.to * step).toFixed(2)),
      label,
      energy: Number(energy.toFixed(2)),
    };
  });
}
