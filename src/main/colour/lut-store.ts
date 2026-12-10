/**
 * Imported LUTs, kept inside the project database (the original .cube file is only read, never
 * changed or needed again). Values are stored as raw float32, red changing fastest.
 */
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';

import { z } from 'zod';

import { parseCube } from '../../shared/colour/cube';
import type { CubeLut } from '../../shared/colour/cube';
import type { LutInfo } from '../../shared/colour/luts';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { parseRow } from '../db/sqlite';
import type { Db } from '../db/sqlite';

/** Bigger than any sane .cube (65³ entries is about 10 MB of text). */
const MAX_FILE_BYTES = 25 * 1024 * 1024;

const InfoRow = z.object({ id: z.string(), name: z.string(), size: z.number().int() });
const DataRow = z.object({ size: z.number().int(), data: z.instanceof(Uint8Array) });

/** Reads and checks a .cube file, then stores it in the project. */
export async function importLut(db: Db, path: string, now = new Date()): Promise<Result<LutInfo>> {
  const info = await stat(path);
  if (info.size > MAX_FILE_BYTES) {
    return err(appError('VALIDATION', 'That file is too large to be a LUT.'));
  }
  const parsed = parseCube(await readFile(path, 'utf8'));
  if (!parsed.ok) {
    return parsed;
  }
  const { size, data, title } = parsed.value;
  const lut: LutInfo = {
    id: randomUUID(),
    name: (title ?? basename(path, extname(path))).slice(0, 80),
    size,
  };
  db.prepare('INSERT INTO luts (id, name, size, data, imported_at) VALUES (?, ?, ?, ?, ?)').run(
    lut.id,
    lut.name,
    size,
    new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    now.toISOString(),
  );
  return ok(lut);
}

export function listLuts(db: Db): LutInfo[] {
  return db
    .prepare('SELECT id, name, size FROM luts ORDER BY imported_at, id')
    .all()
    .map((raw) => parseRow(InfoRow, raw, 'LUT'));
}

export function getLut(db: Db, id: string): CubeLut | undefined {
  const raw = db.prepare('SELECT size, data FROM luts WHERE id = ?').get(id);
  if (raw === undefined) {
    return undefined;
  }
  const row = parseRow(DataRow, raw, 'LUT');
  // Copy into an aligned buffer before viewing the bytes as float32.
  const bytes = new Uint8Array(row.data);
  const data = new Float32Array(bytes.buffer, 0, bytes.byteLength / 4);
  return data.length === row.size ** 3 * 3 ? { title: null, size: row.size, data } : undefined;
}
