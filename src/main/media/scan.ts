/** Finding importable files and fingerprinting them for duplicate detection. Read-only. */
import { createHash } from 'node:crypto';
import { open, readdir, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';

export const VIDEO_EXTENSIONS: readonly string[] = [
  'mp4',
  'mov',
  'm4v',
  'mts',
  'm2ts',
  'mkv',
  'avi',
  'webm',
  'mxf',
  '3gp',
];
export const AUDIO_EXTENSIONS: readonly string[] = [
  'wav',
  'mp3',
  'm4a',
  'aac',
  'flac',
  'aif',
  'aiff',
  'ogg',
  'opus',
  'caf',
];
/** Stills: photos, logos, transparent PNG stickers (formats Chromium can draw). */
export const IMAGE_EXTENSIONS: readonly string[] = ['png', 'jpg', 'jpeg', 'webp'];
const SUPPORTED = new Set([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, ...IMAGE_EXTENSIONS]);

const MAX_DEPTH = 20;
const HASH_CHUNK = 1024 * 1024;

export function isSupportedExtension(path: string): boolean {
  return SUPPORTED.has(extname(path).slice(1).toLowerCase());
}

export interface ScanResult {
  readonly files: readonly string[];
  readonly unsupported: readonly string[];
}

/**
 * Expands selected files and folders into a sorted list of supported files. Hidden files,
 * symlinks and project folders (containing project.sqlite) are skipped.
 */
export async function scanPaths(
  paths: readonly string[],
  signal: AbortSignal,
): Promise<ScanResult> {
  const files: string[] = [];
  const unsupported: string[] = [];

  const visit = async (path: string, depth: number): Promise<void> => {
    if (signal.aborted || depth > MAX_DEPTH) {
      return;
    }
    const info = await stat(path);
    if (info.isFile()) {
      (isSupportedExtension(path) ? files : unsupported).push(path);
      return;
    }
    if (!info.isDirectory()) {
      return;
    }
    const entries = await readdir(path, { withFileTypes: true });
    if (entries.some((entry) => entry.name === 'project.sqlite')) {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) {
        continue;
      }
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        await visit(child, depth + 1);
      } else if (entry.isFile()) {
        (isSupportedExtension(child) ? files : unsupported).push(child);
      }
    }
  };

  for (const path of paths) {
    await visit(path, 0);
  }
  const unique = [...new Set(files)].sort((a, b) => a.localeCompare(b));
  return { files: unique, unsupported };
}

/**
 * Fast content fingerprint: SHA-256 of the size plus the first and last 1 MiB. Detects the same
 * clip imported twice (even from a different folder) without reading multi-GB files in full.
 */
export async function fingerprint(
  path: string,
): Promise<{ hash: string; size: number; mtimeMs: number }> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    const hash = createHash('sha256');
    hash.update(String(info.size));
    const head = Buffer.alloc(Math.min(HASH_CHUNK, info.size));
    await handle.read(head, 0, head.length, 0);
    hash.update(head);
    if (info.size > HASH_CHUNK) {
      const tailLength = Math.min(HASH_CHUNK, info.size - HASH_CHUNK);
      const tail = Buffer.alloc(tailLength);
      await handle.read(tail, 0, tailLength, info.size - tailLength);
      hash.update(tail);
    }
    return { hash: hash.digest('hex'), size: info.size, mtimeMs: Math.floor(info.mtimeMs) };
  } finally {
    await handle.close();
  }
}
