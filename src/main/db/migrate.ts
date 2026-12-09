import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { getUserVersion, transaction } from './sqlite';
import type { Db } from './sqlite';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export interface MigrationOutcome {
  readonly from: number;
  readonly to: number;
}

/** Latest schema version for a migration list (versions must be 1..n with no gaps). */
export function latestVersion(migrations: readonly Migration[]): number {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(
        `Migration "${migration.name}" has version ${String(migration.version)}, expected ${String(index + 1)}`,
      );
    }
  });
  return migrations.length;
}

/** Fails without touching the database if it was written by a newer app version. */
export function checkSupportedVersion(
  db: Db,
  migrations: readonly Migration[],
  what: string,
): Result<number> {
  const current = getUserVersion(db);
  const latest = latestVersion(migrations);
  if (current > latest) {
    return err(
      appError(
        'UNSUPPORTED',
        `This ${what} was saved by a newer version of the app (format v${String(current)}; this version supports up to v${String(latest)}). Update the app to open it.`,
      ),
    );
  }
  return ok(current);
}

/** Applies pending forward-only migrations, each in its own transaction. */
export function migrate(
  db: Db,
  migrations: readonly Migration[],
  what: string,
): Result<MigrationOutcome> {
  const supported = checkSupportedVersion(db, migrations, what);
  if (!supported.ok) {
    return supported;
  }
  const from = supported.value;
  for (const migration of migrations) {
    if (migration.version > from) {
      transaction(db, () => {
        db.exec(migration.sql);
        db.exec(`PRAGMA user_version = ${String(migration.version)}`);
      });
    }
  }
  return ok({ from, to: latestVersion(migrations) });
}
