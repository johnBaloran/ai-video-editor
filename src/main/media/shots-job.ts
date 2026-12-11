/**
 * Analysing a clip's shots: FFmpeg decodes small greyscale frames (paused between batches, so
 * memory stays flat), a frame meter measures them, and the result is written as JSON beside a
 * contact sheet of each shot's key frame.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

import { STATS_HEIGHT, STATS_WIDTH } from '../../shared/analysis/frame-stats';
import type { FrameStats } from '../../shared/analysis/frame-stats';
import { analyseFootage } from '../../shared/analysis/shots';
import type { FootageAnalysis } from '../../shared/analysis/shots';
import { appError } from '../../shared/errors';
import type { VideoInfo } from '../../shared/model/media';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { FrameMeter } from './frame-meter';

const BATCH = 64;

/** The key-frame sheet beside an analysis file (or its in-progress .partial file). */
export function shotSheetPath(analysisPath: string): string {
  return analysisPath.replace(/(\.partial)?\.json$/, '.jpg');
}

export function shotFramesArgs(path: string): string[] {
  return [
    ...['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', path, '-an'],
    ...['-vf', `scale=${String(STATS_WIDTH)}:${String(STATS_HEIGHT)}:flags=area,format=gray`],
    ...['-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
  ];
}

export async function analyseShots(options: {
  readonly ffmpeg: string;
  readonly path: string;
  readonly video: VideoInfo;
  readonly durationUs: number;
  readonly output: string;
  readonly meter: FrameMeter;
  readonly signal: AbortSignal;
  readonly onProgress: (fraction: number) => void;
}): Promise<Result<FootageAnalysis>> {
  const rate = options.video.frameRate;
  const expected = Math.max(
    1,
    Math.round((options.durationUs / 1_000_000) * (rate.num / rate.den)),
  );
  const frameBytes = STATS_WIDTH * STATS_HEIGHT;
  const stats: FrameStats[] = [];
  const state: { failure: Result<FootageAnalysis> | null } = { failure: null };
  try {
    await new Promise<void>((resolve) => {
      const child = spawn(options.ffmpeg, shotFramesArgs(options.path), {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const abort = (): void => {
        child.kill('SIGKILL');
      };
      options.signal.addEventListener('abort', abort, { once: true });
      let pending = Buffer.alloc(0);
      let frames: Uint8Array[] = [];
      let busy = Promise.resolve();
      const flush = (all: boolean): void => {
        while (pending.length >= frameBytes) {
          frames.push(new Uint8Array(pending.subarray(0, frameBytes)));
          pending = pending.subarray(frameBytes);
        }
        if (frames.length >= BATCH || (all && frames.length > 0)) {
          const batch = frames;
          frames = [];
          child.stdout.pause();
          busy = busy
            .then(async () => {
              if (state.failure === null) {
                stats.push(...(await options.meter.measure(batch)));
                options.onProgress(Math.min(0.95, stats.length / expected));
              }
            })
            .catch(() => {
              state.failure = err(appError('INTERNAL', 'Footage analysis failed'));
              child.kill('SIGKILL');
            })
            .then(() => {
              child.stdout.resume();
            });
        }
      };
      child.stdout.on('data', (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        flush(false);
      });
      child.on('close', (code) => {
        options.signal.removeEventListener('abort', abort);
        flush(true);
        void busy.then(() => {
          if (state.failure === null && options.signal.aborted) {
            state.failure = err(appError('CANCELLED', 'Footage analysis was cancelled'));
          } else if (state.failure === null && code !== 0) {
            state.failure = err(appError('INTERNAL', 'FFmpeg could not decode this video'));
          }
          resolve();
        });
      });
    });
  } finally {
    options.meter.close();
  }
  if (state.failure !== null) {
    return state.failure;
  }
  const analysis = analyseFootage(stats, rate);
  writeFileSync(options.output, JSON.stringify(analysis));
  return ok(analysis);
}
