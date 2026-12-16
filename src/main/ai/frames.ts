/**
 * Still frames for Claude Code to look at: small JPEGs (long side 512) read from the clip with
 * FFmpeg, straight into memory. Nothing is written anywhere, and no file path is handed out.
 */
import { grabJpeg, keyFrameArgs } from './describe-shots';
import { toFrames } from '../../shared/brand';
import { appError } from '../../shared/errors';
import type { MediaRecord } from '../../shared/model/media';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { formatTimecode, framesToSeconds, microsToFrames } from '../../shared/time';

export interface Still {
  readonly frame: number;
  readonly timecode: string;
  /** Base64 JPEG. */
  readonly jpeg: string;
}

/** Which frames to show: the ones asked for (kept inside the clip), or `count` spread evenly. */
export function framesToShow(
  length: number,
  at: readonly number[] | undefined,
  count: number | undefined,
): number[] {
  const last = Math.max(0, length - 1);
  if (at !== undefined) {
    return [...new Set(at.map((frame) => Math.min(frame, last)))].sort((a, b) => a - b);
  }
  const n = Math.max(1, Math.min(count ?? 6, length));
  // The middle of each of n equal parts: never the very first or last frame (often black).
  return [...new Set(Array.from({ length: n }, (_, i) => Math.floor(((i + 0.5) * length) / n)))];
}

export async function grabStills(options: {
  readonly ffmpeg: string;
  readonly record: MediaRecord;
  readonly at: readonly number[] | undefined;
  readonly count: number | undefined;
  readonly signal: AbortSignal;
}): Promise<Result<Still[]>> {
  const video = options.record.info.video;
  if (video === null || options.record.kind !== 'video') {
    return err(appError('UNSUPPORTED', 'That media has no picture'));
  }
  if (options.record.status !== 'online') {
    return err(appError('NOT_FOUND', 'That clip’s file is missing — the user needs to relink it'));
  }
  const rate = video.frameRate;
  const length = microsToFrames(options.record.info.durationUs, rate, 'floor');
  const stills: Still[] = [];
  for (const frame of framesToShow(length, options.at, options.count)) {
    const seconds = framesToSeconds(toFrames(frame), rate);
    const jpeg = await grabJpeg(
      options.ffmpeg,
      keyFrameArgs(options.record.path, seconds, video),
      options.signal,
    );
    if (jpeg !== null) {
      stills.push({
        frame,
        timecode: formatTimecode(toFrames(frame), rate),
        jpeg: jpeg.toString('base64'),
      });
    }
  }
  return stills.length === 0
    ? err(appError('IO', 'Couldn’t read any frames from that clip'))
    : ok(stills);
}
