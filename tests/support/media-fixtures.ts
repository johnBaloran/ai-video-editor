/**
 * Generates small, license-free test media with FFmpeg (never commit real footage).
 * Requires ffmpeg/ffprobe — tests fail with a clear message if they're missing.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { candidateDirs, findBinary } from '../../src/main/ffmpeg/discovery';
import type { MediaTools } from '../../src/main/media/media-service';

export async function requireTools(): Promise<MediaTools> {
  const dirs = candidateDirs(null, process.env['PATH']);
  const [ffmpeg, ffprobe] = await Promise.all([
    findBinary('ffmpeg', dirs),
    findBinary('ffprobe', dirs),
  ]);
  if (!ffmpeg.found || !ffprobe.found) {
    throw new Error('Integration tests need FFmpeg and FFprobe: brew install ffmpeg');
  }
  return { ffmpeg: ffmpeg.path, ffprobe: ffprobe.path };
}

export interface Fixtures {
  readonly root: string;
  /** 3 s 640×360 H.264 at 29.97 with AAC audio and a creation time. */
  readonly h264: string;
  /** Byte-identical copy of h264 under another name (duplicate detection). */
  readonly h264Copy: string;
  /** 2 s 10-bit HEVC with a 90° display rotation (vertical phone-style clip). */
  readonly hevcRotated: string;
  /** 2 s WAV tone. */
  readonly wav: string;
  /** 1 s H.264 at 25 fps without audio, in a sub-folder. */
  readonly nested: string;
  /** Not media. */
  readonly text: string;
}

function ffmpeg(tools: MediaTools, args: readonly string[]): void {
  execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
}

export function makeFixtures(tools: MediaTools, root: string): Fixtures {
  mkdirSync(join(root, 'day2'), { recursive: true });
  const h264 = join(root, 'DJI_0001.MP4');
  ffmpeg(tools, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=30000/1001',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000',
    '-t',
    '3',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-metadata',
    'creation_time=2026-06-01T18:30:00Z',
    h264,
  ]);
  const h264Copy = join(root, 'copy of DJI_0001.MP4');
  copyFileSync(h264, h264Copy);

  const hevcRaw = join(root, 'hevc-raw.mp4');
  ffmpeg(tools, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=30',
    '-t',
    '2',
    '-c:v',
    'libx265',
    '-pix_fmt',
    'yuv420p10le',
    '-tag:v',
    'hvc1',
    '-x265-params',
    'log-level=error',
    hevcRaw,
  ]);
  const hevcRotated = join(root, 'DJI_0002.MP4');
  ffmpeg(tools, ['-display_rotation', '90', '-i', hevcRaw, '-c', 'copy', hevcRotated]);
  execFileSync('rm', [hevcRaw]);

  const wav = join(root, 'ambience.wav');
  ffmpeg(tools, ['-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100', '-t', '2', wav]);

  const nested = join(root, 'day2', 'DJI_0003.MP4');
  ffmpeg(tools, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=25',
    '-t',
    '1',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    nested,
  ]);

  const text = join(root, 'notes.txt');
  writeFileSync(text, 'shot list');
  return { root, h264, h264Copy, hevcRotated, wav, nested, text };
}
