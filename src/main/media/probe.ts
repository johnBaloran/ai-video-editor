/**
 * FFprobe → MediaInfo. FFprobe output is a trust boundary: it's validated with zod, and only the
 * fields we rely on are required. Inspect every file — never assume camera settings (§5).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { z } from 'zod';

import { appError } from '../../shared/errors';
import type { AudioInfo, MediaInfo, MediaKind, VideoInfo } from '../../shared/model/media';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { FRAME_RATES, rational } from '../../shared/time';
import type { Rational } from '../../shared/time';

const execFileAsync = promisify(execFile);

const NumericString = z.union([z.string(), z.number()]).transform(String);
const Tags = z.record(z.string(), z.unknown()).optional();

const ProbeStreamSchema = z.looseObject({
  index: z.number().int(),
  codec_type: z.string().optional(),
  codec_name: z.string().optional(),
  profile: z.string().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  pix_fmt: z.string().optional(),
  r_frame_rate: z.string().optional(),
  avg_frame_rate: z.string().optional(),
  bits_per_raw_sample: NumericString.optional(),
  color_space: z.string().optional(),
  color_transfer: z.string().optional(),
  color_primaries: z.string().optional(),
  color_range: z.string().optional(),
  duration: NumericString.optional(),
  sample_rate: NumericString.optional(),
  channels: z.number().int().optional(),
  channel_layout: z.string().optional(),
  disposition: z.looseObject({ attached_pic: z.number().optional() }).optional(),
  side_data_list: z.array(z.looseObject({ rotation: z.number().optional() })).optional(),
  tags: Tags,
});

export const ProbeSchema = z.looseObject({
  streams: z.array(ProbeStreamSchema),
  format: z.looseObject({
    format_name: z.string().optional(),
    duration: NumericString.optional(),
    bit_rate: NumericString.optional(),
    tags: Tags,
  }),
});
export type Probe = z.infer<typeof ProbeSchema>;
type ProbeStream = z.infer<typeof ProbeStreamSchema>;

export async function runFfprobe(ffprobePath: string, filePath: string): Promise<Result<unknown>> {
  try {
    const { stdout } = await execFileAsync(
      ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
    );
    const json: unknown = JSON.parse(stdout);
    return ok(json);
  } catch (caught) {
    const message = caught instanceof Error ? caught.message.split('\n').slice(-2).join(' ') : '';
    return err(appError('UNSUPPORTED', `FFprobe could not read this file. ${message}`.trim()));
  }
}

/** "2.002000" → 2002000 µs, exactly (no float). Returns null for anything that isn't a decimal. */
export function parseDecimalMicros(value: string | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (match === null) {
    return null;
  }
  const whole = match[1] ?? '0';
  const fraction = (match[2] ?? '').padEnd(6, '0').slice(0, 6);
  const micros = BigInt(whole) * 1_000_000n + BigInt(fraction);
  return micros > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(micros);
}

/** "30000/1001" → {30000, 1001}; "0/0" and garbage → null. */
export function parseRational(value: string | undefined): Rational | null {
  const match = /^(\d+)\/(\d+)$/.exec(value ?? '');
  if (match === null) {
    return null;
  }
  const num = Number(match[1]);
  const den = Number(match[2]);
  return num > 0 && den > 0 ? rational(num, den) : null;
}

function relativeDifference(a: Rational, b: Rational): number {
  const x = a.num / a.den;
  const y = b.num / b.den;
  return Math.abs(x - y) / Math.max(x, y);
}

/** Snaps a measured average rate to the nearest standard rate if within 0.5%. */
function nearestStandardRate(rate: Rational): Rational {
  let best: Rational = rate;
  let bestDiff = 0.005;
  for (const standard of Object.values(FRAME_RATES)) {
    const diff = relativeDifference(rate, standard);
    if (diff < bestDiff) {
      best = standard;
      bestDiff = diff;
    }
  }
  return best;
}

function normaliseRotation(stream: ProbeStream): VideoInfo['rotation'] {
  const raw = stream.side_data_list?.find((entry) => entry.rotation !== undefined)?.rotation ?? 0;
  const degrees = (((Math.round(raw / 90) * 90) % 360) + 360) % 360;
  switch (degrees) {
    case 90:
      return 90;
    case 180:
      return 180;
    case 270:
      return 270;
    default:
      return 0;
  }
}

function bitDepthOf(stream: ProbeStream): number | null {
  const raw = Number(stream.bits_per_raw_sample);
  if (Number.isInteger(raw) && raw > 0) {
    return raw;
  }
  const fromFormat = /p(\d{2})(?:le|be)?$/.exec(stream.pix_fmt ?? '');
  if (fromFormat?.[1] !== undefined) {
    return Number(fromFormat[1]);
  }
  return stream.pix_fmt === undefined ? null : 8;
}

const isRealVideo = (stream: ProbeStream): boolean =>
  stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1;

function videoInfoOf(stream: ProbeStream): Result<VideoInfo> {
  const realRate = parseRational(stream.r_frame_rate);
  const averageRate = parseRational(stream.avg_frame_rate);
  const measured = averageRate ?? realRate;
  if (stream.width === undefined || stream.height === undefined || measured === null) {
    return err(appError('UNSUPPORTED', 'The video stream has no size or frame rate.'));
  }
  const variableFrameRate =
    realRate !== null && averageRate !== null && relativeDifference(realRate, averageRate) > 0.01;
  const frameRate =
    variableFrameRate || realRate === null ? nearestStandardRate(measured) : realRate;
  const transfer = stream.color_transfer ?? null;
  return ok({
    codec: stream.codec_name ?? 'unknown',
    profile: stream.profile ?? null,
    width: stream.width,
    height: stream.height,
    rotation: normaliseRotation(stream),
    frameRate,
    variableFrameRate,
    pixelFormat: stream.pix_fmt ?? null,
    bitDepth: bitDepthOf(stream),
    colorSpace: stream.color_space ?? null,
    colorTransfer: transfer,
    colorPrimaries: stream.color_primaries ?? null,
    colorRange: stream.color_range ?? null,
    hdr: transfer === 'arib-std-b67' || transfer === 'smpte2084',
  });
}

function audioInfoOf(stream: ProbeStream): AudioInfo | null {
  const sampleRate = Number(stream.sample_rate);
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || stream.channels === undefined) {
    return null;
  }
  return {
    codec: stream.codec_name ?? 'unknown',
    sampleRate,
    channels: stream.channels,
    channelLayout: stream.channel_layout ?? null,
  };
}

function creationTime(probe: Probe, video: ProbeStream | undefined): string | null {
  for (const tags of [probe.format.tags, video?.tags]) {
    const value = tags?.['creation_time'];
    if (typeof value === 'string') {
      const date = new Date(value);
      // 1904/1970 epoch values mean "not set" in MP4/MOV.
      if (!Number.isNaN(date.getTime()) && date.getUTCFullYear() >= 1990) {
        return date.toISOString();
      }
    }
  }
  return null;
}

const PLAYABLE_VIDEO_CODECS = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);

/** Heuristic: will Chromium's <video> play this smoothly and frame-accurately without a proxy? */
export function isProxyRecommended(video: VideoInfo | null): boolean {
  if (video === null) {
    return false;
  }
  const chroma = video.pixelFormat ?? '';
  return (
    !PLAYABLE_VIDEO_CODECS.has(video.codec) ||
    video.variableFrameRate ||
    chroma.includes('422') ||
    chroma.includes('444') ||
    (video.bitDepth ?? 8) > 10 ||
    // HDR plays through our HLG → Rec.709 proxy, so it looks the same as on export.
    video.hdr
  );
}

export interface NormalisedProbe {
  readonly kind: MediaKind;
  readonly info: MediaInfo;
  readonly recordedAt: string | null;
  readonly proxyRecommended: boolean;
}

export function normaliseProbe(raw: unknown): Result<NormalisedProbe> {
  const parsed = ProbeSchema.safeParse(raw);
  if (!parsed.success) {
    return err(appError('UNSUPPORTED', 'FFprobe returned unexpected data for this file.'));
  }
  const probe = parsed.data;
  const videoStream = probe.streams.find(isRealVideo);
  const audioStream = probe.streams.find((stream) => stream.codec_type === 'audio');

  let video: VideoInfo | null = null;
  if (videoStream !== undefined) {
    const info = videoInfoOf(videoStream);
    if (!info.ok) {
      return info;
    }
    video = info.value;
  }
  const audio = audioStream === undefined ? null : audioInfoOf(audioStream);
  if (video === null && audio === null) {
    return err(appError('UNSUPPORTED', 'No playable video or audio stream found.'));
  }

  // Image demuxers (png_pipe, jpeg_pipe, image2, …) mean a single still picture.
  const formatName = probe.format.format_name ?? '';
  if (video !== null && audio === null && /^image2$|_pipe$/.test(formatName)) {
    return ok({
      kind: 'image',
      info: { container: formatName, durationUs: 0, bitRate: null, video, audio: null },
      recordedAt: creationTime(probe, videoStream),
      proxyRecommended: false,
    });
  }

  const durationUs =
    parseDecimalMicros(probe.format.duration) ??
    parseDecimalMicros(videoStream?.duration) ??
    parseDecimalMicros(audioStream?.duration);
  if (durationUs === null || durationUs === 0) {
    return err(appError('UNSUPPORTED', 'The file has no duration (still image or damaged file).'));
  }
  const bitRate = Number(probe.format.bit_rate);

  return ok({
    kind: video === null ? 'audio' : 'video',
    info: {
      container: probe.format.format_name ?? 'unknown',
      durationUs,
      bitRate: Number.isSafeInteger(bitRate) && bitRate >= 0 ? bitRate : null,
      video,
      audio,
    },
    recordedAt: creationTime(probe, videoStream),
    proxyRecommended: isProxyRecommended(video),
  });
}
