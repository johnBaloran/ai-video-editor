import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { makeMasks, maskSize } from '../../src/main/media/mask-job';
import type { MaskBatch } from '../../src/main/media/mask-bridge';
import { normaliseProbe, runFfprobe } from '../../src/main/media/probe';
import type { MediaTools } from '../../src/main/media/media-service';
import { appError } from '../../src/shared/errors';
import { readMaskIndex } from '../../src/shared/masks/mask-file';
import type { VideoInfo } from '../../src/shared/model/media';
import { err } from '../../src/shared/result';
import { redIsPerson } from '../../src/main/media/red-key-masks';
import { requireTools } from '../support/media-fixtures';

let temp: string;
let tools: MediaTools;
let clip: string;
let video: VideoInfo;
let durationUs: number;

/** 640×360, 25 fps, 2 s: a 160×160 red box moving right 8 px a frame, on blue. */
const boxLeft = (frame: number): number => 40 + frame * 8;

beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), 'ave-masks-'));
  tools = await requireTools();
  clip = join(temp, 'box.mp4');
  execFileSync(tools.ffmpeg, [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:size=640x360:rate=25:d=2'],
    ...['-f', 'lavfi', '-i', 'color=c=red:size=160x160:rate=25:d=2'],
    ...['-filter_complex', "[0][1]overlay=x='40+n*8':y=100:eval=frame"],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-crf', '10', clip],
  ]);
  const probe = await runFfprobe(tools.ffprobe, clip);
  if (!probe.ok) {
    throw new Error('probe failed');
  }
  const info = normaliseProbe(probe.value);
  if (!info.ok || info.value.info.video === null) {
    throw new Error('no video');
  }
  video = info.value.info.video;
  durationUs = info.value.info.durationUs;
}, 60_000);

afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

const run = (output: string, segment = redIsPerson, signal = new AbortController().signal) =>
  makeMasks({
    ffmpeg: tools.ffmpeg,
    path: clip,
    video,
    durationUs,
    output,
    signal,
    onProgress: () => undefined,
    segment,
  });

describe('person mask job', () => {
  it('sizes masks to the picture, long side 512, even', () => {
    expect(maskSize(video)).toEqual({ width: 512, height: 288 });
    expect(maskSize({ ...video, width: 1920, height: 1080, rotation: 90 })).toEqual({
      width: 288,
      height: 512,
    });
  });

  it('writes one mask per frame, in order, matching the shape', async () => {
    const output = join(temp, 'box.mask');
    const result = await run(output);
    expect(result.ok).toBe(true);
    const bytes = readFileSync(output);
    const index = readMaskIndex(bytes);
    if (index === null) {
      throw new Error('unreadable mask file');
    }
    expect(index.frames).toBe(50);
    expect([index.width, index.height]).toEqual([512, 288]);
    expect(index.rate).toEqual({ num: 25, den: 1 });
    const scale = 512 / 640;
    for (const frame of [0, 17, 49]) {
      const [offset, length] = index.offsets[frame] ?? [0, 0];
      const mask = inflateRawSync(bytes.subarray(offset, offset + length));
      expect(mask.length).toBe(512 * 288);
      const at = (x: number, y: number): number => mask[Math.round(y) * 512 + Math.round(x)] ?? -1;
      const centreX = (boxLeft(frame) + 80) * scale;
      expect(at(centreX, 180 * scale), `frame ${String(frame)} inside`).toBe(255);
      expect(at((boxLeft(frame) - 20) * scale, 180 * scale), `frame ${String(frame)} left`).toBe(0);
      expect(at(centreX, 50 * scale), `frame ${String(frame)} above`).toBe(0);
      // Landmarks travel with the shape.
      const points = index.landmarks[frame];
      expect(points?.[0]).toBeCloseTo((boxLeft(frame) + 80) / 640, 1);
    }
  }, 60_000);

  it('fails cleanly when the worker fails, and when cancelled', async () => {
    const broken = await run(join(temp, 'broken.mask'), () =>
      Promise.resolve(err(appError('INTERNAL', 'worker crashed'))),
    );
    expect(broken.ok ? null : broken.error.message).toBe('worker crashed');

    const wrongSize = await run(join(temp, 'wrong.mask'), (batch: MaskBatch) =>
      redIsPerson({ ...batch, width: 4, height: 4 }),
    );
    expect(wrongSize.ok ? null : wrongSize.error.code).toBe('INTERNAL');

    const controller = new AbortController();
    const cancelled = await run(
      join(temp, 'cancelled.mask'),
      (batch: MaskBatch) => {
        controller.abort();
        return redIsPerson(batch);
      },
      controller.signal,
    );
    expect(cancelled.ok ? null : cancelled.error.code).toBe('CANCELLED');
  }, 60_000);
});
