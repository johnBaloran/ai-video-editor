/**
 * FFmpeg recipes for derived assets (thumbnails, filmstrips, waveforms, proxies). Argument
 * builders are pure so they can be unit-tested; all outputs go into the project's cache folder.
 * Source files are only ever read (`-i`).
 */
import { FILMSTRIP_FRAMES, isStill } from '../../shared/model/media';
import type { DerivedKind, MediaInfo, MediaRole } from '../../shared/model/media';
import type { Rational } from '../../shared/time';

export const THUMBNAIL_WIDTH = 480;
export const FILMSTRIP_HEIGHT = 90;
/** Waveform resolution: one peak byte per 10 ms. */
export const WAVEFORM_PEAKS_PER_SECOND = 100;
export const WAVEFORM_SAMPLE_RATE = 8_000;

export const DERIVED_FILES: Readonly<Record<DerivedKind, (mediaId: string) => string>> = {
  thumbnail: (id) => `cache/thumbnails/${id}.jpg`,
  filmstrip: (id) => `cache/filmstrips/${id}.jpg`,
  waveform: (id) => `cache/waveforms/${id}.bin`,
  proxy: (id) => `cache/proxies/${id}.mp4`,
  analysis: (id) => `cache/analysis/${id}.jpg`,
  denoised: (id) => `cache/denoised/${id}.m4a`,
  mask: (id) => `cache/masks/${id}.mask`,
  shots: (id) => `cache/shots/${id}.json`,
  // Not a cache: transcripts can be corrected by hand, so they live with the project's data.
  transcript: (id) => `transcripts/${id}.json`,
};

/** Kinds generated automatically after import. Proxies are only automatic when recommended. */
export function automaticKinds(
  info: MediaInfo,
  proxyRecommended: boolean,
  role: MediaRole = 'footage',
  /** Also find shots in footage (the "Analyse shots on import" setting). */
  shots = false,
): DerivedKind[] {
  const kinds: DerivedKind[] = [];
  if (isStill(info)) {
    return ['thumbnail']; // nothing moves, so no filmstrip; no proxy needed
  }
  if (info.video !== null) {
    kinds.push('thumbnail', 'filmstrip');
  }
  if (info.audio !== null) {
    kinds.push('waveform');
  }
  if (info.video !== null && proxyRecommended) {
    kinds.push('proxy');
  }
  if (info.video !== null && role === 'reference') {
    kinds.push('analysis');
  }
  if (info.video !== null && role === 'footage' && shots) {
    kinds.push('shots');
  }
  return kinds;
}

function seconds(micros: number): string {
  return (micros / 1_000_000).toFixed(3);
}

/** Poster frame ~10% in (max 1 s), so it isn't a black first frame. */
export function thumbnailArgs(source: string, output: string, durationUs: number): string[] {
  const at = Math.min(1_000_000, Math.floor(durationUs / 10));
  return [
    '-ss',
    seconds(at),
    '-i',
    source,
    '-frames:v',
    '1',
    '-vf',
    `scale='min(${String(THUMBNAIL_WIDTH)},iw)':-2`,
    '-q:v',
    '4',
    '-y',
    output,
  ];
}

/**
 * A single horizontal strip of evenly spaced frames. Each frame is its own accurate seek (`-ss`
 * before `-i` decodes only from the nearest keyframe), so it is correct for long-GOP footage
 * where keyframes are seconds apart, and fast for long clips.
 */
export function filmstripArgs(source: string, output: string, durationUs: number): string[] {
  const inputs: string[] = [];
  const scaled: string[] = [];
  for (let index = 0; index < FILMSTRIP_FRAMES; index++) {
    const at = Math.floor(((index + 0.5) * durationUs) / FILMSTRIP_FRAMES);
    inputs.push('-ss', seconds(at), '-i', source);
    scaled.push(
      `[${String(index)}:v:0]scale=-2:${String(FILMSTRIP_HEIGHT)},setsar=1[f${String(index)}]`,
    );
  }
  const stack = `${scaled.map((_, index) => `[f${String(index)}]`).join('')}hstack=inputs=${String(FILMSTRIP_FRAMES)}[strip]`;
  return [
    ...inputs,
    '-filter_complex',
    `${scaled.join(';')};${stack}`,
    '-map',
    '[strip]',
    '-frames:v',
    '1',
    '-q:v',
    '5',
    '-y',
    output,
  ];
}

/** Mono 16-bit PCM at a low rate on stdout; peaks are computed in Node (see WaveformBuilder). */
export function waveformArgs(source: string): string[] {
  return [
    '-i',
    source,
    '-map',
    '0:a:0',
    '-ac',
    '1',
    '-ar',
    String(WAVEFORM_SAMPLE_RATE),
    '-f',
    's16le',
    '-acodec',
    'pcm_s16le',
    'pipe:1',
  ];
}

const PROXY_BITRATES: Readonly<Record<number, string>> = { 540: '4M', 720: '6M', 1080: '12M' };

/**
 * H.264 proxy (plays in Chromium on every Mac) via the VideoToolbox hardware encoder. VFR sources
 * are conformed to a constant rate so frame stepping is exact. Rotation is applied (autorotate),
 * so proxies are always upright.
 */
/**
 * Escapes a value (e.g. a file path) for an FFmpeg filter option inside a filter graph: once
 * for the option parser, then again for the graph parser.
 */
export function escapeFilterValue(value: string): string {
  const option = value.replace(/[\\':]/g, (c) => `\\${c}`);
  return option.replace(/[\\'[\],;]/g, (c) => `\\${c}`);
}

/** Picture filters for a proxy; HLG footage goes through the HLG → Rec.709 LUT on the way. */
export function proxyFilters(height: number, hlgCube: string | null): string {
  const scale = `scale=-2:${String(height)}`;
  if (hlgCube === null) {
    return scale;
  }
  // YUV → RGB with the BT.2020 matrix, in planar float (packed 16-bit RGB converts wrongly in
  // FFmpeg 9.1), through the LUT, then back to YUV with the BT.709 matrix.
  return [
    scale,
    'scale=in_color_matrix=bt2020:in_range=tv',
    'format=gbrpf32le',
    `lut3d=file=${escapeFilterValue(hlgCube)}:interp=trilinear`,
    'scale=out_color_matrix=bt709:out_range=tv',
    'format=yuv420p',
  ].join(',');
}

export function proxyArgs(
  source: string,
  output: string,
  height: number,
  frameRate: Rational,
  variableFrameRate: boolean,
  hlgCube: string | null = null,
): string[] {
  return [
    '-i',
    source,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    proxyFilters(height, hlgCube),
    ...(variableFrameRate
      ? ['-fps_mode', 'cfr', '-r', `${String(frameRate.num)}/${String(frameRate.den)}`]
      : []),
    '-c:v',
    'h264_videotoolbox',
    '-b:v',
    PROXY_BITRATES[height] ?? '6M',
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    // Converted HLG is plain SDR Rec.709 now; say so, so players don't treat it as HDR.
    ...(hlgCube === null
      ? []
      : [
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-colorspace',
          'bt709',
          '-color_range',
          'tv',
        ]),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-y',
    output,
  ];
}

/**
 * Turns a stream of mono s16le samples into one peak byte (0–255) per bucket.
 * Handles chunks that split a sample across boundaries.
 */
export class WaveformBuilder {
  private readonly peaks: number[] = [];
  private current = 0;
  private count = 0;
  private carry: Buffer | null = null;
  private readonly samplesPerBucket = WAVEFORM_SAMPLE_RATE / WAVEFORM_PEAKS_PER_SECOND;

  push(chunk: Buffer): void {
    const data = this.carry === null ? chunk : Buffer.concat([this.carry, chunk]);
    const usable = data.length - (data.length % 2);
    for (let offset = 0; offset < usable; offset += 2) {
      const sample = Math.abs(data.readInt16LE(offset));
      if (sample > this.current) {
        this.current = sample;
      }
      this.count += 1;
      if (this.count === this.samplesPerBucket) {
        this.flushBucket();
      }
    }
    this.carry = usable < data.length ? data.subarray(usable) : null;
  }

  finish(): Buffer {
    if (this.count > 0) {
      this.flushBucket();
    }
    return Buffer.from(this.peaks);
  }

  private flushBucket(): void {
    this.peaks.push(Math.min(255, Math.round((this.current / 32_768) * 255)));
    this.current = 0;
    this.count = 0;
  }
}

/**
 * Background-noise reduction (FFmpeg afftdn, an FFT denoiser): a cleaned copy of the sound that
 * the preview plays. Export applies the same filter, so what you hear is what you get.
 */
export const DENOISE_FILTER = 'afftdn=nr=12:nf=-30:tn=1';

export function denoiseArgs(source: string, output: string): string[] {
  return ['-i', source, '-vn', '-af', DENOISE_FILTER, '-c:a', 'aac', '-b:a', '192k', '-y', output];
}
