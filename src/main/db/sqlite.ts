import { DatabaseSync } from 'node:sqlite';

import { z } from 'zod';

export type Db = DatabaseSync;

export function openDatabase(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;
  `);
  return db;
}

/** Runs `fn` in a write transaction; rolls back on any throw. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK');
    }
    throw error;
  }
}

/**
 * Validates a row from SQLite. Rows are a trust boundary (files can be edited or corrupted), so a
 * mismatch throws: it indicates corruption or a bug, not a user error.
 */
export function parseRow<S extends z.ZodType>(schema: S, row: unknown, what: string): z.output<S> {
  const parsed = schema.safeParse(row);
  if (!parsed.success) {
    throw new Error(`Unexpected ${what} data in database: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/** Parses a JSON text column and validates it. */
export function parseJsonColumn<S extends z.ZodType>(
  schema: S,
  text: string,
  what: string,
): z.output<S> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON in ${what} column`);
  }
  return parseRow(schema, value, what);
}

const UserVersionRow = z.object({ user_version: z.number().int().nonnegative() });

export function getUserVersion(db: Db): number {
  return parseRow(UserVersionRow, db.prepare('PRAGMA user_version').get(), 'user_version')
    .user_version;
}
