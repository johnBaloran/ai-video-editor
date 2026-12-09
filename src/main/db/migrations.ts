/**
 * Forward-only schema migrations. Never edit a released migration — append a new one.
 * Tables use STRICT so SQLite enforces column types.
 */
import type { Migration } from './migrate';

/** project.sqlite inside each project folder (docs/DATA_MODEL.md). */
export const PROJECT_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'project and edit history',
    sql: `
      CREATE TABLE project (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        settings_json TEXT NOT NULL
      ) STRICT;

      CREATE TABLE edit_history (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        command_json TEXT NOT NULL,
        inverse_json TEXT NOT NULL,
        label TEXT NOT NULL,
        origin TEXT NOT NULL CHECK (origin IN ('user', 'ai')),
        undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX edit_history_undone ON edit_history (undone, seq);
    `,
  },
];

/** app.sqlite in Electron's userData folder: app-wide state only. */
export const APP_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'recent projects and preferences',
    sql: `
      CREATE TABLE recent_projects (
        path TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        last_opened_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE preferences (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      ) STRICT;
    `,
  },
];
