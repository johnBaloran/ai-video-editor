/**
 * Person masks for export: a clip's masks as a lossless greyscale video, one frame per source
 * frame, with the clip's fixes and edge refinement applied by the same code the preview uses.
 * FFmpeg then treats it like the clip's own footage (same seek, speed and placement).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

import { appError } from '../../shared/errors';
import { readMaskIndex } from '../../shared/masks/mask-file';
import { maskFrameFor, refineMask } from '../../shared/masks/person';
import type { PersonParams } from '../../shared/masks/person';
import type { SequenceTimeline } from '../../shared/model/timeline';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';

/** Mask videos kept between exports (the most recently used); older ones are deleted. */
const KEEP_MASK_VIDEOS = 24;

/** Clips share a mask video when they use the same media, edges and fixes. */
export function maskKey(mediaId: string, person: PersonParams): string {
  return `${mediaId}|${String(person.soften)}|${String(person.grow)}|${JSON.stringify(person.fixes)}`;
}

export async function writeMaskVideo(options: {
  readonly ffmpeg: string;
  readonly maskFile: string;
  readonly person: PersonParams;
  readonly output: string;
  readonly signal: AbortSignal;
}): Promise<Result<void>> {
  const bytes = readFileSync(options.maskFile);
  const index = readMaskIndex(bytes);
  if (index === null) {
    return err(appError('INTERNAL', 'The person masks are unreadable — find the person again'));
  }
  const { width, height, rate } = index;
  const partial = `${options.output}.partial.mkv`;
  const child = spawn(
    options.ffmpeg,
    [
      ...['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray'],
      ...['-s', `${String(width)}x${String(height)}`],
      ...['-framerate', `${String(rate.num)}/${String(rate.den)}`, '-i', '-'],
      ...['-c:v', 'ffv1', '-y', partial],
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const closed = new Promise<number | null>((resolve) => {
    child.on('close', resolve);
  });
  const abort = (): void => {
    child.kill('SIGKILL');
  };
  options.signal.addEventListener('abort', abort, { once: true });
  const empty = new Uint8Array(width * height);
  try {
    for (let frame = 0; frame < index.frames && !options.signal.aborted; frame++) {
      const use = maskFrameFor(options.person, frame, index.frames);
      const [offset, length] = use === null ? [0, 0] : (index.offsets[use] ?? [0, 0]);
      const mask =
        length === 0
          ? empty
          : refineMask(
              inflateRawSync(bytes.subarray(offset, offset + length)),
              width,
              height,
              options.person,
            );
      if (!child.stdin.write(mask)) {
        await new Promise((resolve) => child.stdin.once('drain', resolve));
      }
    }
    child.stdin.end();
    const code = await closed;
    if (options.signal.aborted) {
      return err(appError('CANCELLED', 'Export was cancelled'));
    }
    if (code !== 0) {
      return err(
        appError('INTERNAL', `Couldn’t prepare person masks for export: ${stderr.trim()}`),
      );
    }
    renameSync(partial, options.output);
    return ok(undefined);
  } finally {
    options.signal.removeEventListener('abort', abort);
    rmSync(partial, { force: true });
  }
}

/**
 * Mask videos for every clip in the sequence that uses its person mask, made once and kept in
 * `cacheDir` (keyed by the mask file's version and the clip's edges and fixes).
 */
export async function prepareMaskVideos(options: {
  readonly ffmpeg: string;
  readonly sequence: SequenceTimeline;
  /** Each media's mask file and its version (only media whose masks are ready). */
  readonly maskFiles: ReadonlyMap<string, { readonly path: string; readonly version: string }>;
  readonly cacheDir: string;
  readonly signal: AbortSignal;
}): Promise<Result<Map<string, string>>> {
  const videos = new Map<string, string>();
  mkdirSync(options.cacheDir, { recursive: true });
  for (const clip of options.sequence.clips) {
    const file = options.maskFiles.get(clip.mediaId);
    if (clip.person === undefined || file === undefined) {
      continue;
    }
    const key = maskKey(clip.mediaId, clip.person);
    if (videos.has(key)) {
      continue;
    }
    const name = createHash('sha256').update(`${file.version}|${key}`).digest('hex');
    const output = join(options.cacheDir, `${name}.mkv`);
    if (existsSync(output)) {
      // Reused: counts as recently used, so pruning keeps it.
      const now = new Date();
      utimesSync(output, now, now);
    } else {
      const written = await writeMaskVideo({
        ffmpeg: options.ffmpeg,
        maskFile: file.path,
        person: clip.person,
        output,
        signal: options.signal,
      });
      if (!written.ok) {
        return written;
      }
    }
    videos.set(key, output);
  }
  pruneMaskVideos(options.cacheDir, new Set(videos.values()));
  return ok(videos);
}

/** Keeps the newest mask videos (never one this export uses). */
export function pruneMaskVideos(cacheDir: string, inUse: ReadonlySet<string>): void {
  const files = readdirSync(cacheDir)
    .filter((name) => name.endsWith('.mkv') && !name.includes('.partial'))
    .map((name) => join(cacheDir, name))
    .filter((path) => !inUse.has(path))
    .map((path) => ({ path, time: statSync(path).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const file of files.slice(Math.max(0, KEEP_MASK_VIDEOS - inUse.size))) {
    rmSync(file.path, { force: true });
  }
}
