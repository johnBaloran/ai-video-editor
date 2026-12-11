import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { clearExportCache } from '../../src/main/export/export-cache';

const temp = mkdtempSync(join(tmpdir(), 'ave-export-cache-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

describe('clearing the export cache', () => {
  it('deletes rendered chunks and mask videos, reports the bytes, and keeps everything else', () => {
    const project = join(temp, 'Project');
    for (const dir of ['cache/render', 'cache/export-masks/sub', 'cache/proxies', 'cache/masks']) {
      mkdirSync(join(project, dir), { recursive: true });
    }
    writeFileSync(join(project, 'cache/render/a.mp4'), Buffer.alloc(1000));
    writeFileSync(join(project, 'cache/export-masks/sub/b.mkv'), Buffer.alloc(500));
    writeFileSync(join(project, 'cache/proxies/p.mp4'), Buffer.alloc(300));
    writeFileSync(join(project, 'cache/masks/m.mask'), Buffer.alloc(200));
    writeFileSync(join(project, 'project.sqlite'), 'db');

    expect(clearExportCache(project)).toBe(1500);
    expect(existsSync(join(project, 'cache/render'))).toBe(false);
    expect(existsSync(join(project, 'cache/export-masks'))).toBe(false);
    for (const kept of ['cache/proxies/p.mp4', 'cache/masks/m.mask', 'project.sqlite']) {
      expect(existsSync(join(project, kept)), kept).toBe(true);
    }
    // Nothing there: nothing freed, no error.
    expect(clearExportCache(project)).toBe(0);
  });
});
