/** On-disk layout of a project folder (docs/DATA_MODEL.md#project-folder). */
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const PROJECT_DB_FILE = 'project.sqlite';

export const PROJECT_SUBDIRS = [
  'cache/thumbnails',
  'cache/filmstrips',
  'cache/waveforms',
  'cache/proxies',
  'cache/analysis',
  'transcripts',
  'backups',
  'exports',
] as const;

export const BACKUPS_DIR = 'backups';
export const MAX_BACKUPS = 10;

/** Accepts either the project folder or the project.sqlite file inside it. */
export function resolveProjectDir(selected: string): string {
  return basename(selected) === PROJECT_DB_FILE ? dirname(selected) : selected;
}

export function projectDbPath(dir: string): string {
  return join(dir, PROJECT_DB_FILE);
}

export function isProjectDir(dir: string): boolean {
  return existsSync(projectDbPath(dir));
}

/** True if the path doesn't exist, or is an empty directory (ignoring .DS_Store). */
export function isUsableNewProjectDir(dir: string): boolean {
  if (!existsSync(dir)) {
    return true;
  }
  if (!statSync(dir).isDirectory()) {
    return false;
  }
  return readdirSync(dir).every((entry) => entry === '.DS_Store');
}

/** Creates any missing standard subfolders. Never deletes or overwrites anything. */
export function ensureProjectDirs(dir: string): void {
  for (const sub of PROJECT_SUBDIRS) {
    mkdirSync(join(dir, sub), { recursive: true });
  }
}

export function backupFileName(now: Date): string {
  // 2026-12-09T12:47:30.123Z → 20261209-124730123 (sorts chronologically)
  const stamp = now
    .toISOString()
    .replace(/[-:.Z]/g, '')
    .replace('T', '-');
  return `project-${stamp}.sqlite`;
}
