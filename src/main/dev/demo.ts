/**
 * `npm run dev:demo`: a ready-made project from generated media, for trying the app without real
 * footage. Runs only when AVE_DEMO_DIR is set. The first launch makes a few small clips with
 * FFmpeg (test patterns and tones — nothing personal or copyrighted), creates a project and
 * imports them; later launches reopen it.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { MediaService } from '../media/media-service';
import type { ProjectService } from '../project/project-service';
import { isProjectDir } from '../project/project-files';

const run = promisify(execFile);

/** Two shooting days at 29.97 like a DJI camera, landscape, with sound; and a 120 BPM beat. */
export function demoMediaArgs(dir: string): { file: string; args: string[] }[] {
  const clip = (
    file: string,
    pattern: string,
    recorded: string,
    tone: number,
  ): {
    file: string;
    args: string[];
  } => ({
    file,
    args: [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', `${pattern}=size=640x360:rate=30000/1001`],
      ...['-f', 'lavfi', '-i', `sine=frequency=${String(tone)}:sample_rate=48000`],
      ...['-t', '8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
      ...['-metadata', `creation_time=${recorded}`, join(dir, file)],
    ],
  });
  return [
    clip('DEMO_0001.MP4', 'testsrc2', '2026-12-10T10:00:00Z', 330),
    clip('DEMO_0002.MP4', 'smptebars', '2026-12-10T10:05:00Z', 440),
    clip('DEMO_0003.MP4', 'testsrc', '2026-12-11T16:30:00Z', 550),
    {
      file: 'beat-120bpm.wav',
      args: [
        ...['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i'],
        // A low thump every half second (120 BPM) for 30 s.
        "aevalsrc='0.8*sin(2*PI*70*t)*exp(-18*mod(t,0.5))':s=48000:d=30",
        join(dir, 'beat-120bpm.wav'),
      ],
    },
  ];
}

export async function openDemo(options: {
  readonly dir: string;
  readonly ffmpeg: () => Promise<string | null>;
  readonly projects: ProjectService;
  readonly media: MediaService;
}): Promise<void> {
  const project = join(options.dir, 'Demo project');
  if (isProjectDir(project)) {
    await options.projects.open(project);
    return;
  }
  const ffmpeg = await options.ffmpeg();
  if (ffmpeg === null) {
    return; // the app says FFmpeg is missing as usual
  }
  const mediaDir = join(options.dir, 'media');
  mkdirSync(mediaDir, { recursive: true });
  for (const { file, args } of demoMediaArgs(mediaDir)) {
    if (!existsSync(join(mediaDir, file))) {
      await run(ffmpeg, args);
    }
  }
  const created = await options.projects.create(project);
  if (created.ok) {
    options.media.startImport([mediaDir], 'footage');
  }
}
