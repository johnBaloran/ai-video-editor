import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { getUserVersion, transaction } from './sqlite';
import type { Db } from './sqlite';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  /**
   * Rebuilds a table other tables point to (SQLite can't alter a CHECK in place). Foreign keys
   * are switched off around the transaction — otherwise dropping the old table would cascade
   * deletes into its children — and checked before it commits.
   */
  readonly rebuildsParent?: boolean;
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
      const rebuild = migration.rebuildsParent === true;
      if (rebuild) {
        db.exec('PRAGMA foreign_keys = OFF'); // no effect inside a transaction, so set it first
      }
      try {
        transaction(db, () => {
          db.exec(migration.sql);
          if (rebuild) {
            const broken = db.prepare('PRAGMA foreign_key_check').all();
            if (broken.length > 0) {
              throw new Error(
                `Migration ${String(migration.version)} left ${String(broken.length)} broken references`,
              );
            }
          }
          db.exec(`PRAGMA user_version = ${String(migration.version)}`);
        });
      } finally {
        if (rebuild) {
          db.exec('PRAGMA foreign_keys = ON');
        }
      }
    }
  }
  return ok({ from, to: latestVersion(migrations) });
}
