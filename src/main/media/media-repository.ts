/** SQL access for the media library in project.sqlite. Every row read is validated. */
import { TranscriptionLanguageSchema } from '../../shared/transcription';
import type { TranscriptionLanguage } from '../../shared/transcription';
import { basename, dirname } from 'node:path';

import { z } from 'zod';

import {
  DERIVED_KINDS,
  DERIVED_STATUSES,
  MEDIA_KINDS,
  MEDIA_ROLES,
  MEDIA_STATUSES,
  MediaInfoSchema,
} from '../../shared/model/media';
import { RhythmSchema } from '../../shared/model/rhythm';
import type { Rhythm } from '../../shared/model/rhythm';
import { StyleProfileSchema } from '../../shared/model/style-profile';
import type { StyleProfile } from '../../shared/model/style-profile';
import type {
  Collection,
  DerivedAsset,
  DerivedKind,
  MediaItem,
  MediaRecord,
} from '../../shared/model/media';
import { parseJsonColumn, parseRow } from '../db/sqlite';
import type { Db } from '../db/sqlite';
import { isProxyRecommended } from './probe';

const MediaRow = z.object({
  id: z.uuid(),
  path: z.string(),
  file_name: z.string(),
  size_bytes: z.number().int(),
  mtime_ms: z.number().int(),
  content_hash: z.string(),
  kind: z.enum(MEDIA_KINDS),
  status: z.enum(MEDIA_STATUSES),
  info_json: z.string(),
  probe_json: z.string(),
  recorded_at: z.string().nullable(),
  imported_at: z.string(),
  favourite: z.union([z.literal(0), z.literal(1)]),
  role: z.enum(MEDIA_ROLES),
  language: TranscriptionLanguageSchema,
  display_name: z.string().nullable(),
});
type MediaRowData = z.infer<typeof MediaRow>;

const MEDIA_COLUMNS =
  'id, path, file_name, size_bytes, mtime_ms, content_hash, kind, status, info_json, probe_json, recorded_at, imported_at, favourite, role, language, display_name';

function toRecord(row: MediaRowData): MediaRecord {
  return {
    id: row.id,
    path: row.path,
    fileName: row.file_name,
    sizeBytes: row.size_bytes,
    mtimeMs: row.mtime_ms,
    contentHash: row.content_hash,
    kind: row.kind,
    status: row.status,
    info: parseJsonColumn(MediaInfoSchema, row.info_json, 'media info'),
    probeJson: row.probe_json,
    recordedAt: row.recorded_at,
    importedAt: row.imported_at,
    favourite: row.favourite === 1,
    role: row.role,
    language: row.language,
    displayName: row.display_name,
  };
}

export function insertMedia(db: Db, record: MediaRecord): void {
  db.prepare(
    `INSERT INTO media (${MEDIA_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.path,
    record.fileName,
    record.sizeBytes,
    record.mtimeMs,
    record.contentHash,
    record.kind,
    record.status,
    JSON.stringify(record.info),
    record.probeJson,
    record.recordedAt,
    record.importedAt,
    record.favourite ? 1 : 0,
    record.role,
    record.language,
    record.displayName,
  );
}

export function getMediaRecord(db: Db, id: string): MediaRecord | undefined {
  const raw = db.prepare(`SELECT ${MEDIA_COLUMNS} FROM media WHERE id = ?`).get(id);
  return raw === undefined ? undefined : toRecord(parseRow(MediaRow, raw, 'media'));
}

export function listMediaRecords(db: Db): MediaRecord[] {
  return db
    .prepare(`SELECT ${MEDIA_COLUMNS} FROM media ORDER BY imported_at, file_name`)
    .all()
    .map((raw) => toRecord(parseRow(MediaRow, raw, 'media')));
}

export function mediaExists(db: Db, id: string): boolean {
  return db.prepare('SELECT 1 FROM media WHERE id = ?').get(id) !== undefined;
}

const IdRow = z.object({ id: z.uuid() });

export function findMediaIdByPath(db: Db, path: string): string | undefined {
  const raw = db.prepare('SELECT id FROM media WHERE path = ?').get(path);
  return raw === undefined ? undefined : parseRow(IdRow, raw, 'media id').id;
}

export function findMediaIdByHash(db: Db, hash: string, sizeBytes: number): string | undefined {
  const raw = db
    .prepare('SELECT id FROM media WHERE content_hash = ? AND size_bytes = ? LIMIT 1')
    .get(hash, sizeBytes);
  return raw === undefined ? undefined : parseRow(IdRow, raw, 'media id').id;
}

export function setMediaStatus(db: Db, id: string, status: MediaItem['status']): void {
  db.prepare('UPDATE media SET status = ? WHERE id = ?').run(status, id);
}

export function relinkMedia(db: Db, id: string, path: string, mtimeMs: number): void {
  db.prepare(
    "UPDATE media SET path = ?, file_name = ?, mtime_ms = ?, status = 'online' WHERE id = ?",
  ).run(path, basename(path), mtimeMs, id);
}

export function deleteMedia(db: Db, id: string): void {
  db.prepare('DELETE FROM media WHERE id = ?').run(id);
}

export function setDisplayName(db: Db, id: string, name: string | null): void {
  db.prepare('UPDATE media SET display_name = ? WHERE id = ?').run(name, id);
}

export function setLanguage(db: Db, id: string, language: TranscriptionLanguage): void {
  db.prepare('UPDATE media SET language = ? WHERE id = ?').run(language, id);
}

export function setFavourite(db: Db, id: string, favourite: boolean): void {
  db.prepare('UPDATE media SET favourite = ? WHERE id = ?').run(favourite ? 1 : 0, id);
}

export function isFavourite(db: Db, id: string): boolean {
  return getMediaRecord(db, id)?.favourite === true;
}

// --- tags ----------------------------------------------------------------------------------

const TagRow = z.object({ media_id: z.uuid(), tag: z.string() });

/** Normalised tag set: trimmed, de-duplicated case-insensitively, sorted. */
export function normaliseTags(tags: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (trimmed.length > 0 && !seen.has(trimmed.toLowerCase())) {
      seen.set(trimmed.toLowerCase(), trimmed);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export function getTags(db: Db, mediaId: string): string[] {
  return db
    .prepare('SELECT media_id, tag FROM media_tags WHERE media_id = ? ORDER BY tag')
    .all(mediaId)
    .map((raw) => parseRow(TagRow, raw, 'tag').tag);
}

export function setTags(db: Db, mediaId: string, tags: readonly string[]): void {
  db.prepare('DELETE FROM media_tags WHERE media_id = ?').run(mediaId);
  const insert = db.prepare('INSERT INTO media_tags (media_id, tag) VALUES (?, ?)');
  for (const tag of normaliseTags(tags)) {
    insert.run(mediaId, tag);
  }
}

// --- collections ---------------------------------------------------------------------------

const CollectionRow = z.object({ id: z.uuid(), name: z.string() });
const ItemRow = z.object({ collection_id: z.uuid(), media_id: z.uuid() });

export function getCollection(db: Db, id: string): { id: string; name: string } | undefined {
  const raw = db.prepare('SELECT id, name FROM collections WHERE id = ?').get(id);
  return raw === undefined ? undefined : parseRow(CollectionRow, raw, 'collection');
}

export function findCollectionByName(db: Db, name: string): string | undefined {
  const raw = db
    .prepare('SELECT id, name FROM collections WHERE lower(name) = lower(?)')
    .get(name.trim());
  return raw === undefined ? undefined : parseRow(CollectionRow, raw, 'collection').id;
}

export function insertCollection(db: Db, id: string, name: string, now: Date = new Date()): void {
  db.prepare('INSERT INTO collections (id, name, created_at) VALUES (?, ?, ?)').run(
    id,
    name,
    now.toISOString(),
  );
}

export function renameCollection(db: Db, id: string, name: string): void {
  db.prepare('UPDATE collections SET name = ? WHERE id = ?').run(name, id);
}

export function deleteCollection(db: Db, id: string): void {
  db.prepare('DELETE FROM collections WHERE id = ?').run(id);
}

export function collectionMediaIds(db: Db, collectionId: string): string[] {
  return db
    .prepare('SELECT collection_id, media_id FROM collection_items WHERE collection_id = ?')
    .all(collectionId)
    .map((raw) => parseRow(ItemRow, raw, 'collection item').media_id);
}

export function mediaCollectionIds(db: Db, mediaId: string): string[] {
  return db
    .prepare('SELECT collection_id, media_id FROM collection_items WHERE media_id = ?')
    .all(mediaId)
    .map((raw) => parseRow(ItemRow, raw, 'collection item').collection_id);
}

export function addToCollection(db: Db, collectionId: string, mediaIds: readonly string[]): void {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO collection_items (collection_id, media_id) VALUES (?, ?)',
  );
  for (const mediaId of mediaIds) {
    insert.run(collectionId, mediaId);
  }
}

export function removeFromCollection(
  db: Db,
  collectionId: string,
  mediaIds: readonly string[],
): void {
  const remove = db.prepare(
    'DELETE FROM collection_items WHERE collection_id = ? AND media_id = ?',
  );
  for (const mediaId of mediaIds) {
    remove.run(collectionId, mediaId);
  }
}

export function listCollections(db: Db): Collection[] {
  const items = db
    .prepare('SELECT collection_id, media_id FROM collection_items')
    .all()
    .map((raw) => parseRow(ItemRow, raw, 'collection item'));
  return db
    .prepare('SELECT id, name FROM collections ORDER BY name COLLATE NOCASE')
    .all()
    .map((raw) => {
      const row = parseRow(CollectionRow, raw, 'collection');
      return {
        id: row.id,
        name: row.name,
        mediaIds: items
          .filter((item) => item.collection_id === row.id)
          .map((item) => item.media_id),
      };
    });
}

// --- derived assets ------------------------------------------------------------------------

const DerivedRow = z.object({
  media_id: z.uuid(),
  kind: z.enum(DERIVED_KINDS),
  status: z.enum(DERIVED_STATUSES),
  file: z.string().nullable(),
  error: z.string().nullable(),
  updated_at: z.string(),
});
export type DerivedRowData = z.infer<typeof DerivedRow>;

export function setDerived(
  db: Db,
  mediaId: string,
  kind: DerivedKind,
  status: DerivedAsset['status'],
  file: string | null,
  error: string | null,
  now: Date = new Date(),
): void {
  db.prepare(
    `INSERT INTO derived_assets (media_id, kind, status, file, error, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (media_id, kind) DO UPDATE SET
       status = excluded.status, file = excluded.file, error = excluded.error,
       updated_at = excluded.updated_at`,
  ).run(mediaId, kind, status, file, error, now.toISOString());
}

export function getDerived(db: Db, mediaId: string, kind: DerivedKind): DerivedRowData | undefined {
  const raw = db
    .prepare(
      'SELECT media_id, kind, status, file, error, updated_at FROM derived_assets WHERE media_id = ? AND kind = ?',
    )
    .get(mediaId, kind);
  return raw === undefined ? undefined : parseRow(DerivedRow, raw, 'derived asset');
}

export function listDerived(db: Db, mediaId?: string): DerivedRowData[] {
  const sql = 'SELECT media_id, kind, status, file, error, updated_at FROM derived_assets';
  const rows =
    mediaId === undefined
      ? db.prepare(sql).all()
      : db.prepare(`${sql} WHERE media_id = ?`).all(mediaId);
  return rows.map((raw) => parseRow(DerivedRow, raw, 'derived asset'));
}

// --- library snapshot ----------------------------------------------------------------------

const TempoRow = z.object({ media_id: z.string(), rhythm_json: z.string() });

export function listMediaItems(db: Db): MediaItem[] {
  const tags = db
    .prepare('SELECT media_id, tag FROM media_tags ORDER BY tag')
    .all()
    .map((raw) => parseRow(TagRow, raw, 'tag'));
  const derived = listDerived(db);
  const tempos = new Map(
    db
      .prepare('SELECT media_id, rhythm_json FROM media_rhythms')
      .all()
      .map((raw) => {
        const row = parseRow(TempoRow, raw, 'rhythm');
        const rhythm = parseJsonColumn(RhythmSchema, row.rhythm_json, 'rhythm');
        return [row.media_id, { bpm: rhythm.bpm, analysedAt: rhythm.analysedAt }] as const;
      }),
  );

  return listMediaRecords(db).map((record) => {
    const assets: Partial<Record<DerivedKind, DerivedAsset>> = {};
    for (const row of derived) {
      if (row.media_id === record.id) {
        assets[row.kind] = { status: row.status, version: row.updated_at, error: row.error };
      }
    }
    return {
      id: record.id,
      path: record.path,
      fileName: record.fileName,
      folder: dirname(record.path),
      sizeBytes: record.sizeBytes,
      kind: record.kind,
      status: record.status,
      info: record.info,
      recordedAt: record.recordedAt,
      importedAt: record.importedAt,
      favourite: record.favourite,
      language: record.language,
      displayName: record.displayName,
      role: record.role,
      tags: tags.filter((tag) => tag.media_id === record.id).map((tag) => tag.tag),
      proxyRecommended: isProxyRecommended(record.info.video),
      tempo: tempos.get(record.id) ?? null,
      derived: assets,
    };
  });
}

// --- style profiles (reference analysis) ----------------------------------------

const ProfileRow = z.object({ profile_json: z.string() });

export function setStyleProfile(db: Db, mediaId: string, profile: StyleProfile): void {
  db.prepare(
    `INSERT INTO style_profiles (media_id, profile_json, analysed_at) VALUES (?, ?, ?)
     ON CONFLICT (media_id) DO UPDATE SET profile_json = excluded.profile_json,
       analysed_at = excluded.analysed_at`,
  ).run(mediaId, JSON.stringify(profile), profile.analysedAt);
}

export function getStyleProfile(db: Db, mediaId: string): StyleProfile | undefined {
  const raw = db.prepare('SELECT profile_json FROM style_profiles WHERE media_id = ?').get(mediaId);
  return raw === undefined
    ? undefined
    : parseJsonColumn(
        StyleProfileSchema,
        parseRow(ProfileRow, raw, 'style profile').profile_json,
        'style profile',
      );
}

// --- rhythms (beat tracking) ------------------------------------------------------

const RhythmRow = z.object({ rhythm_json: z.string() });

export function setRhythm(db: Db, mediaId: string, rhythm: Rhythm): void {
  db.prepare(
    `INSERT INTO media_rhythms (media_id, rhythm_json, analysed_at) VALUES (?, ?, ?)
     ON CONFLICT (media_id) DO UPDATE SET rhythm_json = excluded.rhythm_json,
       analysed_at = excluded.analysed_at`,
  ).run(mediaId, JSON.stringify(rhythm), rhythm.analysedAt);
}

export function getRhythm(db: Db, mediaId: string): Rhythm | undefined {
  const raw = db.prepare('SELECT rhythm_json FROM media_rhythms WHERE media_id = ?').get(mediaId);
  return raw === undefined
    ? undefined
    : parseJsonColumn(RhythmSchema, parseRow(RhythmRow, raw, 'rhythm').rhythm_json, 'rhythm');
}
