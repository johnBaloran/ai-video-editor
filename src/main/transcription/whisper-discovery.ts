/**
 * Locates whisper.cpp's `whisper-cli` like FFmpeg: PATH, Homebrew's folders and ~/.local/bin
 * (where a build from source can go). Run with an argument array — never through a shell.
 */
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

import type { BinaryStatus } from '../../shared/ffmpeg';

const execFileAsync = promisify(execFile);

export function whisperDirs(envPath: string | undefined, home = homedir()): string[] {
  const fromPath = (envPath ?? '').split(delimiter).filter((dir) => dir.length > 0);
  return [
    ...new Set([...fromPath, '/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')]),
  ];
}

/** "whisper.cpp version: 1.9.6-dev" → "1.9.6-dev". */
export function parseWhisperVersion(output: string): string | null {
  return /whisper\.cpp version:\s*(\S+)/.exec(output)?.[1] ?? null;
}

export async function findWhisper(dirs: readonly string[]): Promise<BinaryStatus> {
  for (const dir of dirs) {
    const path = join(dir, 'whisper-cli');
    try {
      await access(path, constants.X_OK);
      const { stdout, stderr } = await execFileAsync(path, ['--version'], {
        timeout: 5_000,
        maxBuffer: 1024 * 1024,
      });
      const version = parseWhisperVersion(`${stdout}\n${stderr}`);
      if (version !== null) {
        return { found: true, path, version };
      }
    } catch {
      // not here, or not runnable
    }
  }
  return { found: false, searched: [...dirs] };
}
