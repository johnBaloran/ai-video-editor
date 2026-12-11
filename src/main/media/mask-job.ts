/**
 * Making a clip's person masks: FFmpeg decodes frames at mask size (long side 512); the decoder
 * is paused while each batch goes to the mask worker, so memory stays flat on long clips. The
 * result is one file: each frame's mask (raw-deflated), then an index, then a footer.
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';

import { appError } from '../../shared/errors';
import { MaskFileIndexSchema } from '../../shared/masks/mask-file';
import type { MaskFileIndex } from '../../shared/masks/mask-file';
import { displaySize } from '../../shared/model/media';
import type { VideoInfo } from '../../shared/model/media';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { MASK_MAGIC } from '../../shared/masks/mask-file';
import { MaskBridge } from './mask-bridge';
import type { MaskBatch, MaskBatchResult } from './mask-bridge';

/** Frames per round trip to the worker. */
const BATCH = 16;
const LONG_SIDE = 512;

/** Mask size for a picture: its shape, long side 512, even numbers. */
export function maskSize(video: VideoInfo): { width: number; height: number } {
  const size = displaySize(video);
  const scale = Math.min(1, LONG_SIDE / Math.max(size.width, size.height));
  const even = (v: number): number => Math.max(2, Math.round((v * scale) / 2) * 2);
  return { width: even(size.width), height: even(size.height) };
}

export function maskDecodeArgs(path: string, width: number, height: number): string[] {
  return [
    ...['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', path, '-an'],
    ...['-vf', `scale=${String(width)}:${String(height)},format=rgba`],
    ...['-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
  ];
}

export async function makeMasks(options: {
  readonly ffmpeg: string;
  readonly path: string;
  readonly video: VideoInfo;
  readonly durationUs: number;
  readonly output: string;
  readonly signal: AbortSignal;
  readonly onProgress: (fraction: number) => void;
  readonly segment: (batch: MaskBatch) => Promise<Result<MaskBatchResult>>;
}): Promise<Result<void>> {
  const { width, height } = maskSize(options.video);
  const frameBytes = width * height * 4;
  const rate = options.video.frameRate;
  const expected = Math.max(
    1,
    Math.round((options.durationUs / 1_000_000) * (rate.num / rate.den)),
  );
  const file = openSync(options.output, 'w');
  const offsets: [number, number][] = [];
  const landmarks: (readonly number[] | null)[] = [];
  let written = 0;
  // Set from callbacks, so it lives in an object (narrowing would assume it stays null).
  const state: { failure: Result<void> | null } = { failure: null };

  const process = async (frames: Uint8Array[]): Promise<void> => {
    const first = offsets.length;
    const batch: MaskBatch = {
      width,
      height,
      frames,
      timestampsMs: frames.map((_, i) => ((first + i) * 1000 * rate.den) / rate.num),
    };
    const answered = await options.segment(batch);
    const checked = answered.ok ? MaskBridge.check(batch, answered.value) : answered;
    if (!checked.ok) {
      state.failure = checked;
      return;
    }
    for (const [i, mask] of checked.value.masks.entries()) {
      const packed = deflateRawSync(mask);
      writeSync(file, packed);
      offsets.push([written, packed.length]);
      written += packed.length;
      landmarks.push(checked.value.landmarks[i] ?? null);
    }
    options.onProgress(Math.min(0.99, offsets.length / expected));
  };

  try {
    await new Promise<void>((resolve) => {
      const child = spawn(options.ffmpeg, maskDecodeArgs(options.path, width, height), {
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
            .then(() => (state.failure === null ? process(batch) : undefined))
            .then(() => {
              if (state.failure !== null) {
                child.kill('SIGKILL');
              } else {
                child.stdout.resume();
              }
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
            state.failure = err(appError('CANCELLED', 'Person masks were cancelled'));
          } else if (state.failure === null && code !== 0) {
            state.failure = err(
              appError('INTERNAL', 'FFmpeg could not decode this video for masks'),
            );
          }
          resolve();
        });
      });
    });
    if (state.failure !== null) {
      return state.failure;
    }
    if (offsets.length === 0) {
      return err(appError('INTERNAL', 'No frames were decoded for masks'));
    }
    const index: MaskFileIndex = MaskFileIndexSchema.parse({
      version: 1,
      width,
      height,
      rate,
      frames: offsets.length,
      offsets,
      landmarks,
    });
    const json = Buffer.from(JSON.stringify(index));
    writeSync(file, json);
    const footer = Buffer.alloc(12);
    footer.writeUInt32LE(json.length, 0);
    footer.write(MASK_MAGIC, 4, 'ascii');
    writeSync(file, footer);
    options.onProgress(1);
    return ok(undefined);
  } finally {
    closeSync(file);
  }
}
