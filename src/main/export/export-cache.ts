/**
 * The export's caches in a project folder: rendered picture chunks and person-mask videos. Both
 * are rebuilt automatically on the next export, so clearing them only costs that export time.
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const EXPORT_CACHE_DIRS = ['cache/render', 'cache/export-masks'] as const;

function sizeOf(path: string): number {
  if (!existsSync(path)) {
    return 0;
  }
  const info = statSync(path);
  if (!info.isDirectory()) {
    return info.size;
  }
  return readdirSync(path).reduce((total, name) => total + sizeOf(join(path, name)), 0);
}

/** Deletes the export caches of a project folder; returns the bytes freed. */
export function clearExportCache(projectDir: string): number {
  let freed = 0;
  for (const relative of EXPORT_CACHE_DIRS) {
    const dir = join(projectDir, relative);
    freed += sizeOf(dir);
    rmSync(dir, { recursive: true, force: true });
  }
  return freed;
}
