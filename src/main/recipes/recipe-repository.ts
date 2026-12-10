/** SQL access for recipes (project DB) and templates (app DB). Reads are validated with zod. */
import { z } from 'zod';

import { RecipeSchema } from '../../shared/model/recipe';
import type { Recipe, StoredRecipe } from '../../shared/model/recipe';
import { parseJsonColumn, parseRow } from '../db/sqlite';
import type { Db } from '../db/sqlite';

const Row = z.object({ id: z.uuid(), recipe_json: z.string(), created_at: z.iso.datetime() });

function toStored(raw: unknown, what: string): StoredRecipe {
  const row = parseRow(Row, raw, what);
  return {
    id: row.id,
    recipe: parseJsonColumn(RecipeSchema, row.recipe_json, what),
    createdAt: row.created_at,
  };
}

/** `table` is a fixed name from this module, never user input. */
type Table = 'recipes' | 'templates';

export function listStored(db: Db, table: Table): StoredRecipe[] {
  return db
    .prepare(`SELECT id, recipe_json, created_at FROM ${table} ORDER BY created_at, id`)
    .all()
    .map((raw) => toStored(raw, table));
}

export function getStored(db: Db, table: Table, id: string): StoredRecipe | undefined {
  const raw = db.prepare(`SELECT id, recipe_json, created_at FROM ${table} WHERE id = ?`).get(id);
  return raw === undefined ? undefined : toStored(raw, table);
}

export function insertStored(db: Db, table: Table, stored: StoredRecipe): void {
  db.prepare(`INSERT INTO ${table} (id, recipe_json, created_at) VALUES (?, ?, ?)`).run(
    stored.id,
    JSON.stringify(stored.recipe),
    stored.createdAt,
  );
}

export function updateStored(db: Db, table: Table, id: string, recipe: Recipe): void {
  db.prepare(`UPDATE ${table} SET recipe_json = ? WHERE id = ?`).run(JSON.stringify(recipe), id);
}

export function deleteStored(db: Db, table: Table, id: string): void {
  db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
}
