/**
 * Reference analysis: cut points and per-shot colour from one video pass
 * (`signalstats` + `scdet`), silences and loudness from one audio pass (`silencedetect` +
 * `ebur128`), each printed per frame by FFmpeg's `metadata` filter and parsed here. Building the
 * profile is a pure function, unit-tested without FFmpeg.
 */
import type { Rational } from '../../shared/time';
import type { Shot, StyleProfile } from '../../shared/model/style-profile';

/**
 * Cut detection is adaptive: scdet scores every frame (0–100) and a frame starts a new shot when
 * its score stands far above its neighbourhood. A fixed threshold misses cuts between similar
 * shots (four takes of the same forest score ~8 at a cut against ~0.2 elsewhere).
 */
export const CUT_MIN_SCORE = 3;
/** …and at least this many times the median score of the frames around it. */
export const CUT_RATIO = 5;
const CUT_WINDOW = 12;
/** Two cuts closer than this are one cut (the stronger wins), e.g. a flash across two frames. */
const CUT_MIN_GAP = 3;
/** Quieter than this for at least SILENCE_SECONDS counts as silence. */
const SILENCE_DB = -35;
const SILENCE_SECONDS = 0.25;
/** Analysis works on a small picture: cut and colour detection don't need full resolution. */
const ANALYSIS_HEIGHT = 144;
const SHEET_COLUMNS = 8;
const SHEET_MAX_FRAMES = 48;
const SHEET_TILE_WIDTH = 240;

export function videoAnalysisArgs(source: string): string[] {
  return [
    '-i',
    source,
    '-an',
    '-vf',
    // threshold=100 never fires scdet's own detector; we only want its per-frame score.
    `scale=-2:${String(ANALYSIS_HEIGHT)},format=yuv420p,signalstats,scdet=threshold=100,metadata=mode=print:file=-`,
    '-f',
    'null',
    '-',
  ];
}

export function audioAnalysisArgs(source: string): string[] {
  return [
    '-i',
    source,
    '-vn',
    '-af',
    `silencedetect=noise=${String(SILENCE_DB)}dB:duration=${String(SILENCE_SECONDS)},ebur128=metadata=1,ametadata=mode=print:file=-`,
    '-f',
    'null',
    '-',
  ];
}

/** One frame from each shot's middle, tiled into a single image (at most 48 frames). */
export function contactSheetArgs(
  source: string,
  output: string,
  frames: readonly number[],
): string[] {
  const picked =
    frames.length <= SHEET_MAX_FRAMES
      ? frames
      : Array.from(
          { length: SHEET_MAX_FRAMES },
          (_, i) => frames[Math.floor((i * frames.length) / SHEET_MAX_FRAMES)] ?? 0,
        );
  const columns = Math.min(SHEET_COLUMNS, Math.max(1, picked.length));
  const rows = Math.ceil(picked.length / columns);
  const select = picked.map((frame) => `eq(n\\,${String(frame)})`).join('+');
  return [
    '-i',
    source,
    '-an',
    '-vf',
    `select='${select}',scale=${String(SHEET_TILE_WIDTH)}:-2,tile=${String(columns)}x${String(rows)}:padding=2`,
    '-fps_mode',
    'vfr',
    '-frames:v',
    '1',
    '-q:v',
    '4',
    '-f',
    'image2',
    output,
  ];
}

export interface FrameRecord {
  /** Presentation time in seconds (as printed by FFmpeg). */
  readonly time: number;
  readonly values: ReadonlyMap<string, number>;
}

/**
 * Streaming parser for `metadata=mode=print` output:
 *   frame:12   pts:12288   pts_time:0.48
 *   lavfi.signalstats.YAVG=120.8
 * Only the keys asked for are kept, so long files stay small in memory.
 */
export class MetadataParser {
  private buffered = '';
  private current: { time: number; values: Map<string, number> } | null = null;
  private readonly records: FrameRecord[] = [];

  constructor(private readonly keys: ReadonlySet<string>) {}

  push(chunk: Buffer | string): void {
    this.buffered += chunk.toString();
    const lines = this.buffered.split('\n');
    this.buffered = lines.pop() ?? '';
    for (const line of lines) {
      this.line(line.trim());
    }
  }

  finish(): FrameRecord[] {
    this.line(this.buffered.trim());
    this.buffered = '';
    this.flush();
    return this.records;
  }

  private line(line: string): void {
    if (line.startsWith('frame:')) {
      this.flush();
      const time = /pts_time:(-?[\d.]+)/.exec(line)?.[1];
      this.current = { time: time === undefined ? Number.NaN : Number(time), values: new Map() };
      return;
    }
    const separator = line.indexOf('=');
    if (this.current === null || separator === -1) {
      return;
    }
    const key = line.slice(0, separator);
    if (this.keys.has(key)) {
      const value = Number(line.slice(separator + 1));
      if (Number.isFinite(value)) {
        this.current.values.set(key, value);
      }
    }
  }

  private flush(): void {
    if (this.current !== null && Number.isFinite(this.current.time)) {
      this.records.push(this.current);
    }
    this.current = null;
  }
}

export const VIDEO_KEYS: ReadonlySet<string> = new Set([
  'lavfi.signalstats.YAVG',
  'lavfi.signalstats.UAVG',
  'lavfi.signalstats.VAVG',
  'lavfi.signalstats.SATAVG',
  'lavfi.scd.score',
]);

export const AUDIO_KEYS: ReadonlySet<string> = new Set([
  'lavfi.silence_start',
  'lavfi.silence_end',
  'lavfi.silence_duration',
  'lavfi.r128.I',
]);

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const round = (value: number, places = 3): number => Number(value.toFixed(places));

/** Average 8-bit limited-range BT.709 YUV → display RGB (0–1). */
export function yuvToRgb(y: number, u: number, v: number): { r: number; g: number; b: number } {
  const luma = (y - 16) / 219;
  const cb = (u - 128) / 224;
  const cr = (v - 128) / 224;
  return {
    r: round(clamp01(luma + 1.5748 * cr)),
    g: round(clamp01(luma - 0.1873 * cb - 0.4681 * cr)),
    b: round(clamp01(luma + 1.8556 * cb)),
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** Frames whose change score stands out from their neighbourhood (see CUT_MIN_SCORE/RATIO). */
export function detectCuts(scores: readonly { frame: number; score: number }[]): number[] {
  const candidates: { frame: number; score: number }[] = [];
  scores.forEach((entry, index) => {
    if (entry.score < CUT_MIN_SCORE) {
      return;
    }
    const around = [
      ...scores.slice(Math.max(0, index - CUT_WINDOW), index),
      ...scores.slice(index + 1, index + 1 + CUT_WINDOW),
    ].map((neighbour) => neighbour.score);
    if (entry.score >= CUT_RATIO * median(around)) {
      candidates.push(entry);
    }
  });
  const cuts: { frame: number; score: number }[] = [];
  for (const candidate of candidates) {
    const last = cuts.at(-1);
    if (last !== undefined && candidate.frame - last.frame < CUT_MIN_GAP) {
      if (candidate.score > last.score) {
        cuts[cuts.length - 1] = candidate;
      }
    } else {
      cuts.push(candidate);
    }
  }
  return cuts.map((cut) => cut.frame);
}

export interface ProfileInput {
  readonly frameRate: Rational;
  readonly width: number;
  readonly height: number;
  readonly video: readonly FrameRecord[];
  /** Null when the reference has no audio stream. */
  readonly audio: readonly FrameRecord[] | null;
  readonly analysedAt: string;
}

/** Turns per-frame measurements into a style profile. Times map to the reference's frames. */
export function buildProfile(input: ProfileInput): StyleProfile {
  const fps = input.frameRate.num / input.frameRate.den;
  const origin = input.video[0]?.time ?? 0;
  const frameOf = (seconds: number): number => Math.max(0, Math.round((seconds - origin) * fps));
  const last = input.video.at(-1);
  // Counted from timestamps, so dropped or repeated frames don't shift the result.
  const durationFrames = Math.max(
    1,
    input.video.length,
    last === undefined ? 0 : frameOf(last.time) + 1,
  );

  const cuts = detectCuts(
    input.video.map((record) => ({
      frame: frameOf(record.time),
      score: record.values.get('lavfi.scd.score') ?? 0,
    })),
  ).filter((frame) => frame > 0 && frame < durationFrames);
  const bounds = [0, ...cuts, durationFrames];

  const shots: Shot[] = [];
  for (let index = 0; index < bounds.length - 1; index++) {
    const start = bounds[index] ?? 0;
    const end = bounds[index + 1] ?? durationFrames;
    const frames = input.video.filter((record) => {
      const frame = frameOf(record.time);
      return frame >= start && frame < end;
    });
    const average = (key: string, fallback: number): number =>
      frames.length === 0
        ? fallback
        : frames.reduce((sum, record) => sum + (record.values.get(key) ?? fallback), 0) /
          frames.length;
    // Change between frames inside the shot (its first frame is the cut itself).
    const inside = frames.slice(1);
    const motion =
      inside.length === 0
        ? 0
        : inside.reduce((sum, record) => sum + (record.values.get('lavfi.scd.score') ?? 0), 0) /
          inside.length;
    const y = average('lavfi.signalstats.YAVG', 16);
    const u = average('lavfi.signalstats.UAVG', 128);
    const v = average('lavfi.signalstats.VAVG', 128);
    shots.push({
      start,
      duration: Math.max(1, end - start),
      brightness: round(clamp01((y - 16) / 219)),
      // SATAVG peaks around 128 for fully saturated 8-bit video.
      saturation: round(clamp01(average('lavfi.signalstats.SATAVG', 0) / 128)),
      colour: yuvToRgb(y, u, v),
      motion: round(motion, 4),
    });
  }

  const seconds = shots.map((shot) => shot.duration / fps);
  const totalSeconds = durationFrames / fps;
  return {
    version: 1,
    analysedAt: input.analysedAt,
    frameRate: input.frameRate,
    durationFrames,
    width: input.width,
    height: input.height,
    shots,
    pacing: {
      shotCount: shots.length,
      meanSeconds: round(seconds.reduce((a, b) => a + b, 0) / Math.max(1, seconds.length)),
      medianSeconds: round(median(seconds)),
      minSeconds: round(Math.min(...seconds)),
      maxSeconds: round(Math.max(...seconds)),
      cutsPerMinute: round(totalSeconds > 0 ? (cuts.length / totalSeconds) * 60 : 0, 1),
    },
    audio: input.audio === null ? null : audioSummary(input.audio, frameOf, durationFrames),
  };
}

function audioSummary(
  records: readonly FrameRecord[],
  frameOf: (seconds: number) => number,
  durationFrames: number,
): NonNullable<StyleProfile['audio']> {
  const silences: { start: number; end: number }[] = [];
  let openStart: number | null = null;
  let loudness: number | null = null;
  for (const record of records) {
    const start = record.values.get('lavfi.silence_start');
    const end = record.values.get('lavfi.silence_end');
    const length = record.values.get('lavfi.silence_duration');
    if (start !== undefined) {
      openStart = start;
    }
    if (end !== undefined) {
      // FFmpeg's metadata carries the end and the duration; the start isn't always printed.
      const from = openStart ?? (length === undefined ? null : end - length);
      if (from !== null) {
        silences.push({ start: frameOf(from), end: Math.min(durationFrames, frameOf(end)) });
      }
      openStart = null;
    }
    const integrated = record.values.get('lavfi.r128.I');
    if (integrated !== undefined) {
      loudness = integrated;
    }
  }
  if (openStart !== null) {
    // Silence that runs to the end never gets an end marker.
    silences.push({ start: frameOf(openStart), end: durationFrames });
  }
  const silent = silences.reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0);
  return {
    // ebur128 reports -70 LUFS (its gate floor) for silence: treat that as unmeasurable.
    loudnessLufs: loudness === null || loudness <= -69.9 ? null : Number(loudness.toFixed(1)),
    silences: silences.filter((s) => s.end > s.start),
    audibleRatio: Number(clamp01(1 - silent / Math.max(1, durationFrames)).toFixed(3)),
  };
}

/** A quick look measurement of part of a clip: a few frames a second is plenty for averages. */
export function lookArgs(source: string, fromSeconds: number, durationSeconds: number): string[] {
  return [
    '-ss',
    fromSeconds.toFixed(3),
    '-t',
    durationSeconds.toFixed(3),
    '-i',
    source,
    '-an',
    '-vf',
    `fps=4,scale=-2:${String(ANALYSIS_HEIGHT)},format=yuv420p,signalstats,metadata=mode=print:file=-`,
    '-f',
    'null',
    '-',
  ];
}

/** Average brightness, saturation and colour over measured frames. */
export function summariseLook(records: readonly FrameRecord[]): {
  brightness: number;
  saturation: number;
  colour: { r: number; g: number; b: number };
} {
  const average = (key: string, fallback: number): number =>
    records.length === 0
      ? fallback
      : records.reduce((sum, record) => sum + (record.values.get(key) ?? fallback), 0) /
        records.length;
  const y = average('lavfi.signalstats.YAVG', 16);
  return {
    brightness: round(clamp01((y - 16) / 219)),
    saturation: round(clamp01(average('lavfi.signalstats.SATAVG', 0) / 128)),
    colour: yuvToRgb(
      y,
      average('lavfi.signalstats.UAVG', 128),
      average('lavfi.signalstats.VAVG', 128),
    ),
  };
}
