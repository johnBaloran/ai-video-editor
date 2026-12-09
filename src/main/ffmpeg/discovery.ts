/**
 * Locates ffmpeg/ffprobe (ADR-0006). Apps launched from Finder get a minimal PATH, so common
 * Homebrew locations are always searched too. Binaries are run with an argument array — never
 * through a shell.
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

import type { BinaryStatus, FfmpegStatus } from '../../shared/ffmpeg';

const execFileAsync = promisify(execFile);

export const DEFAULT_SEARCH_DIRS: readonly string[] = ['/opt/homebrew/bin', '/usr/local/bin'];

export type BinaryName = 'ffmpeg' | 'ffprobe';

/** Configured folder first, then PATH, then default locations; duplicates removed. */
export function candidateDirs(configuredDir: string | null, envPath: string | undefined): string[] {
  const fromPath = (envPath ?? '').split(delimiter).filter((dir) => dir.length > 0);
  const ordered = [
    ...(configuredDir === null ? [] : [configuredDir]),
    ...fromPath,
    ...DEFAULT_SEARCH_DIRS,
  ];
  return [...new Set(ordered)];
}

/** Extracts "7.1.2" from "ffmpeg version 7.1.2 Copyright (c) ...". */
export function parseVersion(output: string, name: BinaryName): string | null {
  const match = new RegExp(`^${name} version (\\S+)`, 'm').exec(output);
  return match?.[1] ?? null;
}

async function probe(path: string, name: BinaryName): Promise<string | null> {
  try {
    await access(path, constants.X_OK);
    const { stdout } = await execFileAsync(path, ['-hide_banner', '-version'], {
      timeout: 5_000,
      maxBuffer: 1024 * 1024,
    });
    return parseVersion(stdout, name);
  } catch {
    return null;
  }
}

export async function findBinary(name: BinaryName, dirs: readonly string[]): Promise<BinaryStatus> {
  for (const dir of dirs) {
    const path = join(dir, name);
    const version = await probe(path, name);
    if (version !== null) {
      return { found: true, path, version };
    }
  }
  return { found: false, searched: dirs };
}

export async function getFfmpegStatus(
  configuredDir: string | null,
  envPath: string | undefined = process.env['PATH'],
): Promise<FfmpegStatus> {
  const dirs = candidateDirs(configuredDir, envPath);
  const [ffmpeg, ffprobe] = await Promise.all([
    findBinary('ffmpeg', dirs),
    findBinary('ffprobe', dirs),
  ]);
  return { ffmpeg, ffprobe, configuredDir };
}
