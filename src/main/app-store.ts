/**
 * App-wide state in userData/app.sqlite: recent projects, preferences, recipe templates and
 * grade presets.
 */
import { ApplyModeSchema, JobModeSchema } from '../shared/ai/job-request';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { ColourParamsSchema } from '../shared/colour/grade';
import type { ColourParams } from '../shared/colour/grade';
import type { GradePreset } from '../shared/colour/looks';
import { TextStyleSchema } from '../shared/model/timeline';
import type { TextStyle } from '../shared/model/timeline';
import type { SavedTextStyle } from '../shared/text/styles';
import type { RecentProject } from '../shared/model/project';
import { DEFAULT_APP_SETTINGS, ProxyHeightSchema } from '../shared/settings';
import type { AppSettings, AppSettingsUpdate } from '../shared/settings';
import { APP_MIGRATIONS } from './db/migrations';
import { migrate } from './db/migrate';
import { openDatabase, parseJsonColumn, parseRow } from './db/sqlite';
import type { Db } from './db/sqlite';
import { PROJECT_DB_FILE } from './project/project-files';

const MAX_RECENTS = 20;

const RecentRow = z.object({
  path: z.string(),
  name: z.string(),
  last_opened_at: z.string(),
});

const PreferenceRow = z.object({ value_json: z.string() });

const DecisionRow = z.object({
  title: z.string(),
  labels_json: z.string(),
  outcome: z.enum(['applied', 'rejected']),
  approved: z.number().int(),
  rejected: z.number().int(),
});

export interface AiDecision {
  readonly title: string;
  /** The kinds of change it held ("Trim", "Colour"…). */
  readonly labels: readonly string[];
  readonly outcome: 'applied' | 'rejected';
  readonly approved: number;
  readonly rejected: number;
}

const StyleRow = z.object({
  id: z.string(),
  name: z.string(),
  style_json: z.string(),
  created_at: z.string(),
});

const PresetRow = z.object({
  id: z.string(),
  name: z.string(),
  colour_json: z.string(),
  created_at: z.string(),
});

/** Known preference keys and their value schemas. */
const PREFERENCE_SCHEMAS = {
  ffmpegDir: z.string().min(1).nullable(),
  proxyHeight: ProxyHeightSchema,
  aiEnabled: z.boolean(),
  analyseOnImport: z.boolean(),
  /** The Claude API key, encrypted by safeStorage (base64 ciphertext; never the key). */
  claudeKeyCipher: z.string().min(1),
  claudeKeyHint: z.string().max(4),
  /** The speech model transcription uses (an id from WHISPER_MODELS). */
  whisperModel: z.string().min(1).max(40),
  /** Claude Code may connect through the local bridge (off by default). */
  claudeCodeBridge: z.boolean(),
  /** The user's editing preferences, in their words, shared with the assistant. */
  assistantPreferences: z.string().max(2000),
  /** Names, places and slang passed to Whisper as a hint. */
  whisperVocabulary: z.string().max(600),
  /** Jobs Claude Code asks for: ask the user first (default), or run straight away. */
  assistantJobs: JobModeSchema,
  /** Claude's proposals: wait for approval (default), or apply as soon as they're valid. */
  assistantApply: ApplyModeSchema,
} as const;
type PreferenceKey = keyof typeof PREFERENCE_SCHEMAS;
type PreferenceValue<K extends PreferenceKey> = z.output<(typeof PREFERENCE_SCHEMAS)[K]>;
/** Mapped-type view so generic lookups keep each key's value type (see shared/ipc.ts). */
const PREFERENCES: { readonly [K in PreferenceKey]: z.ZodType<PreferenceValue<K>> } =
  PREFERENCE_SCHEMAS;

import type { Recipe, StoredRecipe } from '../shared/model/recipe';
import { deleteStored, insertStored, listStored } from './recipes/recipe-repository';

export class AppStore {
  private constructor(private readonly db: Db) {}

  /** Opens (and migrates) the app database. Throws if it was written by a newer app version. */
  static open(path: string): AppStore {
    const db = openDatabase(path);
    const migrated = migrate(db, APP_MIGRATIONS, 'app data file');
    if (!migrated.ok) {
      db.close();
      throw new Error(migrated.error.message);
    }
    return new AppStore(db);
  }

  /** Recipe templates: saved once, available in every project. */
  templates(): StoredRecipe[] {
    return listStored(this.db, 'templates');
  }

  saveTemplate(recipe: Recipe, now: Date = new Date()): StoredRecipe {
    const stored: StoredRecipe = { id: randomUUID(), recipe, createdAt: now.toISOString() };
    insertStored(this.db, 'templates', stored);
    return stored;
  }

  deleteTemplate(id: string): void {
    deleteStored(this.db, 'templates', id);
  }

  /** Saved text styles: kept app-wide, oldest first. */
  textStyles(): SavedTextStyle[] {
    return this.db
      .prepare('SELECT id, name, style_json, created_at FROM text_styles ORDER BY created_at, id')
      .all()
      .map((raw) => {
        const row = parseRow(StyleRow, raw, 'text style');
        return {
          id: row.id,
          name: row.name,
          style: parseJsonColumn(TextStyleSchema, row.style_json, 'text style'),
          createdAt: row.created_at,
        };
      });
  }

  saveTextStyle(name: string, style: TextStyle, now: Date = new Date()): SavedTextStyle {
    const saved: SavedTextStyle = {
      id: randomUUID(),
      name: name.trim(),
      style,
      createdAt: now.toISOString(),
    };
    this.db
      .prepare('INSERT INTO text_styles (id, name, style_json, created_at) VALUES (?, ?, ?, ?)')
      .run(saved.id, saved.name, JSON.stringify(style), saved.createdAt);
    return saved;
  }

  deleteTextStyle(id: string): void {
    this.db.prepare('DELETE FROM text_styles WHERE id = ?').run(id);
  }

  /** Saved grades: kept app-wide, newest last. */
  gradePresets(): GradePreset[] {
    return this.db
      .prepare(
        'SELECT id, name, colour_json, created_at FROM grade_presets ORDER BY created_at, id',
      )
      .all()
      .map((raw) => {
        const row = parseRow(PresetRow, raw, 'grade preset');
        return {
          id: row.id,
          name: row.name,
          colour: parseJsonColumn(ColourParamsSchema, row.colour_json, 'grade preset'),
          createdAt: row.created_at,
        };
      });
  }

  saveGradePreset(name: string, colour: ColourParams, now: Date = new Date()): GradePreset {
    const preset: GradePreset = {
      id: randomUUID(),
      name: name.trim(),
      colour,
      createdAt: now.toISOString(),
    };
    this.db
      .prepare('INSERT INTO grade_presets (id, name, colour_json, created_at) VALUES (?, ?, ?, ?)')
      .run(preset.id, preset.name, JSON.stringify(colour), preset.createdAt);
    return preset;
  }

  deleteGradePreset(id: string): void {
    this.db.prepare('DELETE FROM grade_presets WHERE id = ?').run(id);
  }

  close(): void {
    this.db.close();
  }

  touchRecent(path: string, name: string, now: Date = new Date()): void {
    this.db
      .prepare(
        `INSERT INTO recent_projects (path, name, last_opened_at) VALUES (?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET name = excluded.name, last_opened_at = excluded.last_opened_at`,
      )
      .run(path, name, now.toISOString());
    this.db
      .prepare(
        `DELETE FROM recent_projects WHERE path NOT IN
           (SELECT path FROM recent_projects ORDER BY last_opened_at DESC LIMIT ?)`,
      )
      .run(MAX_RECENTS);
  }

  listRecents(): RecentProject[] {
    return this.db
      .prepare(
        'SELECT path, name, last_opened_at FROM recent_projects ORDER BY last_opened_at DESC',
      )
      .all()
      .map((raw) => {
        const row = parseRow(RecentRow, raw, 'recent project');
        return {
          path: row.path,
          name: row.name,
          lastOpenedAt: row.last_opened_at,
          available: existsSync(join(row.path, PROJECT_DB_FILE)),
        };
      });
  }

  isRecent(path: string): boolean {
    return this.db.prepare('SELECT 1 FROM recent_projects WHERE path = ?').get(path) !== undefined;
  }

  removeRecent(path: string): void {
    this.db.prepare('DELETE FROM recent_projects WHERE path = ?').run(path);
  }

  getPreference<K extends PreferenceKey>(key: K): PreferenceValue<K> | undefined {
    const raw = this.db.prepare('SELECT value_json FROM preferences WHERE key = ?').get(key);
    if (raw === undefined) {
      return undefined;
    }
    const row = parseRow(PreferenceRow, raw, 'preference');
    return parseJsonColumn(PREFERENCES[key], row.value_json, `preference "${key}"`);
  }

  settings(): AppSettings {
    return {
      proxyHeight: this.getPreference('proxyHeight') ?? DEFAULT_APP_SETTINGS.proxyHeight,
      aiEnabled: this.getPreference('aiEnabled') ?? DEFAULT_APP_SETTINGS.aiEnabled,
      analyseOnImport:
        this.getPreference('analyseOnImport') ?? DEFAULT_APP_SETTINGS.analyseOnImport,
    };
  }

  updateSettings(update: AppSettingsUpdate): AppSettings {
    if (update.proxyHeight !== undefined) {
      this.setPreference('proxyHeight', update.proxyHeight);
    }
    if (update.aiEnabled !== undefined) {
      this.setPreference('aiEnabled', update.aiEnabled);
    }
    if (update.analyseOnImport !== undefined) {
      this.setPreference('analyseOnImport', update.analyseOnImport);
    }
    return this.settings();
  }

  /** Remembers what the user did with an assistant proposal (keeps the latest 200). */
  recordDecision(decision: AiDecision, now: Date = new Date()): void {
    this.db
      .prepare(
        'INSERT INTO ai_decisions (title, labels_json, outcome, approved, rejected, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        decision.title,
        JSON.stringify(decision.labels),
        decision.outcome,
        decision.approved,
        decision.rejected,
        now.toISOString(),
      );
    this.db
      .prepare(
        'DELETE FROM ai_decisions WHERE id NOT IN (SELECT id FROM ai_decisions ORDER BY id DESC LIMIT 200)',
      )
      .run();
  }

  /** The latest decisions, newest first. */
  decisions(limit = 200): AiDecision[] {
    return this.db
      .prepare(
        'SELECT title, labels_json, outcome, approved, rejected FROM ai_decisions ORDER BY id DESC LIMIT ?',
      )
      .all(limit)
      .map((raw) => {
        const row = parseRow(DecisionRow, raw, 'assistant decision');
        return {
          title: row.title,
          labels: parseJsonColumn(z.array(z.string()), row.labels_json, 'decision labels'),
          outcome: row.outcome,
          approved: row.approved,
          rejected: row.rejected,
        };
      });
  }

  removePreference(key: PreferenceKey): void {
    this.db.prepare('DELETE FROM preferences WHERE key = ?').run(key);
  }

  setPreference<K extends PreferenceKey>(key: K, value: PreferenceValue<K>): void {
    this.db
      .prepare(
        `INSERT INTO preferences (key, value_json) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(key, JSON.stringify(PREFERENCES[key].parse(value)));
  }
}
