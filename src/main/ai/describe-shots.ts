/**
 * Describing a clip's shots with Claude: each shot's key frame as a small JPEG (long side 512),
 * sent in batches with its timecode; the checked replies become searchable notes.
 */
import { spawn } from 'node:child_process';

import {
  DESCRIBE_BATCH,
  DESCRIBE_FRAME_SIZE,
  describeRequest,
  parseDescriptions,
} from '../../shared/ai/describe';
import type { DescribeFrame, ShotDescription } from '../../shared/ai/describe';
import type { FootageAnalysis } from '../../shared/analysis/shots';
import { toFrames } from '../../shared/brand';
import { appError } from '../../shared/errors';
import { displaySize } from '../../shared/model/media';
import type { VideoInfo } from '../../shared/model/media';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { formatTimecode } from '../../shared/time';
import type { ClaudeClient } from './claude-client';

export function keyFrameArgs(path: string, seconds: number, video: VideoInfo): string[] {
  const size = displaySize(video);
  const scale =
    size.width >= size.height
      ? `scale=${String(DESCRIBE_FRAME_SIZE)}:-2`
      : `scale=-2:${String(DESCRIBE_FRAME_SIZE)}`;
  return [
    ...['-hide_banner', '-nostdin', '-loglevel', 'error'],
    ...['-ss', seconds.toFixed(6), '-i', path, '-frames:v', '1', '-an'],
    ...['-vf', scale, '-q:v', '5', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'],
  ];
}

export function grabJpeg(
  ffmpeg: string,
  args: readonly string[],
  signal: AbortSignal,
): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const child = spawn(ffmpeg, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    const abort = (): void => {
      child.kill('SIGKILL');
    };
    signal.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('close', (code) => {
      signal.removeEventListener('abort', abort);
      resolve(code === 0 && chunks.length > 0 ? Buffer.concat(chunks) : null);
    });
  });
}

export async function describeShots(options: {
  readonly ffmpeg: string;
  readonly path: string;
  readonly clipName: string;
  readonly video: VideoInfo;
  readonly analysis: FootageAnalysis;
  readonly client: ClaudeClient;
  readonly signal: AbortSignal;
  readonly onProgress: (fraction: number) => void;
}): Promise<Result<ShotDescription[]>> {
  const rate = options.analysis.rate;
  const shots = options.analysis.shots;
  const described: ShotDescription[] = [];
  for (let start = 0; start < shots.length; start += DESCRIBE_BATCH) {
    const frames: DescribeFrame[] = [];
    for (let index = start; index < Math.min(shots.length, start + DESCRIBE_BATCH); index++) {
      const shot = shots[index];
      if (shot === undefined) {
        continue;
      }
      // The middle of the key frame, so seeking lands on it.
      const seconds = ((shot.keyFrame + 0.5) * rate.den) / rate.num;
      const jpeg = await grabJpeg(
        options.ffmpeg,
        keyFrameArgs(options.path, seconds, options.video),
        options.signal,
      );
      if (options.signal.aborted) {
        return err(appError('CANCELLED', 'Cancelled'));
      }
      if (jpeg !== null) {
        frames.push({
          shot: index,
          timecode: formatTimecode(toFrames(shot.keyFrame), rate),
          jpeg: jpeg.toString('base64'),
        });
      }
    }
    if (frames.length === 0) {
      continue;
    }
    const reply = await options.client.messages(
      describeRequest(options.clipName, frames),
      options.signal,
    );
    if (!reply.ok) {
      return reply;
    }
    const descriptions = parseDescriptions(
      reply.value,
      frames.map((frame) => frame.shot),
    );
    if (descriptions === null) {
      return err(appError('INTERNAL', 'Claude’s reply wasn’t usable — nothing was saved'));
    }
    described.push(...descriptions);
    options.onProgress(Math.min(1, (start + DESCRIBE_BATCH) / shots.length));
  }
  return ok(described);
}
