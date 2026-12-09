/** SQL access for project.sqlite. All reads are validated with zod. */
import { z } from 'zod';

import { EditCommandSchema } from '../../shared/commands/edit-command';
import type { EditCommand, EditOrigin } from '../../shared/commands/edit-command';
import { ProjectSettingsSchema } from '../../shared/model/project';
import type { HistoryState, ProjectSettings } from '../../shared/model/project';
import { parseJsonColumn, parseRow } from '../db/sqlite';
import type { Db } from '../db/sqlite';

const MAX_HISTORY = 500;

const ProjectRow = z.object({
  id: z.uuid(),
  name: z.string(),
  created_at: z.iso.datetime(),
  settings_json: z.string(),
});

export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly settings: ProjectSettings;
}

export function insertProject(db: Db, record: ProjectRecord): void {
  db.prepare(
    `INSERT INTO project (singleton, id, name, created_at, updated_at, settings_json)
     VALUES (1, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.name,
    record.createdAt,
    record.createdAt,
    JSON.stringify(record.settings),
  );
}

export function readProject(db: Db): ProjectRecord {
  const raw = db.prepare('SELECT id, name, created_at, settings_json FROM project').get();
  if (raw === undefined) {
    throw new Error('Project database has no project record');
  }
  const row = parseRow(ProjectRow, raw, 'project');
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    settings: parseJsonColumn(ProjectSettingsSchema, row.settings_json, 'project settings'),
  };
}

export function updateProjectName(db: Db, name: string, now: Date = new Date()): void {
  db.prepare('UPDATE project SET name = ?, updated_at = ?').run(name, now.toISOString());
}

// --- edit history -------------------------------------------------------------------------

const HistoryRow = z.object({
  seq: z.number().int(),
  command_json: z.string(),
  inverse_json: z.string(),
  label: z.string(),
});

export interface HistoryEntry {
  readonly seq: number;
  readonly command: EditCommand;
  readonly inverse: EditCommand;
  readonly label: string;
}

function toEntry(raw: unknown): HistoryEntry {
  const row = parseRow(HistoryRow, raw, 'edit history');
  return {
    seq: row.seq,
    command: parseJsonColumn(EditCommandSchema, row.command_json, 'edit command'),
    inverse: parseJsonColumn(EditCommandSchema, row.inverse_json, 'inverse edit command'),
    label: row.label,
  };
}

/** Records a newly applied command and discards the redo stack. */
export function pushHistory(
  db: Db,
  entry: Omit<HistoryEntry, 'seq'>,
  origin: EditOrigin,
  now: Date = new Date(),
): void {
  db.prepare('DELETE FROM edit_history WHERE undone = 1').run();
  db.prepare(
    `INSERT INTO edit_history (command_json, inverse_json, label, origin, undone, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`,
  ).run(
    JSON.stringify(entry.command),
    JSON.stringify(entry.inverse),
    entry.label,
    origin,
    now.toISOString(),
  );
  db.prepare(
    `DELETE FROM edit_history WHERE seq NOT IN
       (SELECT seq FROM edit_history ORDER BY seq DESC LIMIT ?)`,
  ).run(MAX_HISTORY);
}

const SELECT_ENTRY = 'SELECT seq, command_json, inverse_json, label FROM edit_history';

export function lastUndoable(db: Db): HistoryEntry | undefined {
  const raw = db.prepare(`${SELECT_ENTRY} WHERE undone = 0 ORDER BY seq DESC LIMIT 1`).get();
  return raw === undefined ? undefined : toEntry(raw);
}

export function firstRedoable(db: Db): HistoryEntry | undefined {
  const raw = db.prepare(`${SELECT_ENTRY} WHERE undone = 1 ORDER BY seq ASC LIMIT 1`).get();
  return raw === undefined ? undefined : toEntry(raw);
}

export function setUndone(db: Db, seq: number, undone: boolean): void {
  db.prepare('UPDATE edit_history SET undone = ? WHERE seq = ?').run(undone ? 1 : 0, seq);
}

export function readHistoryState(db: Db): HistoryState {
  const undo = lastUndoable(db);
  const redo = firstRedoable(db);
  return {
    canUndo: undo !== undefined,
    canRedo: redo !== undefined,
    undoLabel: undo?.label ?? null,
    redoLabel: redo?.label ?? null,
  };
}
