import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  candidateDirs,
  DEFAULT_SEARCH_DIRS,
  findBinary,
  getFfmpegStatus,
  parseVersion,
} from '../../src/main/ffmpeg/discovery';

const temp = mkdtempSync(join(tmpdir(), 'ave-ffmpeg-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function fakeBinary(dir: string, name: string, firstLine: string): void {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\necho "${firstLine}"\n`);
  chmodSync(path, 0o755);
}

describe('parseVersion', () => {
  it('extracts the version token', () => {
    expect(parseVersion('ffmpeg version 7.1.2 Copyright (c) 2000-2025', 'ffmpeg')).toBe('7.1.2');
    expect(parseVersion('ffprobe version n8.0-12-gabc Copyright', 'ffprobe')).toBe('n8.0-12-gabc');
    expect(parseVersion('something else', 'ffmpeg')).toBeNull();
    expect(parseVersion('ffprobe version 1', 'ffmpeg')).toBeNull();
  });
});

describe('candidateDirs', () => {
  it('orders configured dir, PATH, then defaults, without duplicates', () => {
    expect(candidateDirs('/custom', '/usr/bin:/opt/homebrew/bin')).toEqual([
      '/custom',
      '/usr/bin',
      '/opt/homebrew/bin',
      ...DEFAULT_SEARCH_DIRS.filter((dir) => dir !== '/opt/homebrew/bin'),
    ]);
    expect(candidateDirs(null, undefined)).toEqual([...DEFAULT_SEARCH_DIRS]);
  });
});

describe('findBinary', () => {
  it('finds the first working binary and reports its version', async () => {
    const empty = join(temp, 'empty');
    const good = join(temp, 'good');
    mkdirSync(empty);
    mkdirSync(good);
    fakeBinary(good, 'ffmpeg', 'ffmpeg version 9.9.9 test build');

    expect(await findBinary('ffmpeg', [empty, good])).toEqual({
      found: true,
      path: join(good, 'ffmpeg'),
      version: '9.9.9',
    });
  });

  it('rejects files that are not ffmpeg', async () => {
    const dir = join(temp, 'impostor');
    mkdirSync(dir);
    fakeBinary(dir, 'ffprobe', 'definitely not ffprobe');
    expect(await findBinary('ffprobe', [dir])).toEqual({ found: false, searched: [dir] });
  });

  it('reports a configured folder in the status', async () => {
    const status = await getFfmpegStatus(join(temp, 'nowhere'), '');
    expect(status.configuredDir).toBe(join(temp, 'nowhere'));
  });
});
