/** Footage notes in the project database, and searching them (FTS5). */
import { z } from 'zod';

import { searchQuery } from '../../shared/analysis/search';
import type { FootageNote, NoteSource, SearchHit, StoredNote } from '../../shared/analysis/search';
import { NoteSourceSchema } from '../../shared/analysis/search';
import { parseRow } from '../db/sqlite';
import type { Db } from '../db/sqlite';

/** Replaces one source's notes for a clip (e.g. after re-analysing it). Call inside a transaction. */
export function replaceNotes(
  db: Db,
  mediaId: string,
  source: NoteSource,
  notes: readonly FootageNote[],
): void {
  db.prepare('DELETE FROM footage_notes WHERE media_id = ? AND source = ?').run(mediaId, source);
  const insert = db.prepare(
    'INSERT INTO footage_notes (media_id, source, from_frame, to_frame, text) VALUES (?, ?, ?, ?, ?)',
  );
  for (const note of notes) {
    insert.run(mediaId, source, note.from, Math.max(note.from, note.to), note.text);
  }
}

const NoteRow = z.object({
  id: z.number().int(),
  source: NoteSourceSchema,
  from_frame: z.number().int(),
  to_frame: z.number().int(),
  text: z.string(),
});

/**
 * Adds descriptions to a clip, replacing any that start at the same frame (one per shot) and
 * keeping the rest. Call inside a transaction.
 */
export function saveDescriptions(db: Db, mediaId: string, notes: readonly FootageNote[]): void {
  const remove = db.prepare(
    "DELETE FROM footage_notes WHERE media_id = ? AND source = 'description' AND from_frame = ?",
  );
  const insert = db.prepare(
    "INSERT INTO footage_notes (media_id, source, from_frame, to_frame, text) VALUES (?, 'description', ?, ?, ?)",
  );
  for (const note of notes) {
    remove.run(mediaId, note.from);
    insert.run(mediaId, note.from, Math.max(note.from, note.to), note.text);
  }
}

/** A clip's notes from one source, in time order. */
export function listNotes(db: Db, mediaId: string, source: NoteSource): StoredNote[] {
  return db
    .prepare(
      'SELECT id, source, from_frame, to_frame, text FROM footage_notes WHERE media_id = ? AND source = ? ORDER BY from_frame, id',
    )
    .all(mediaId, source)
    .map((raw) => {
      const row = parseRow(NoteRow, raw, 'footage note');
      return {
        id: row.id,
        source: row.source,
        from: row.from_frame,
        to: row.to_frame,
        text: row.text,
      };
    });
}

/** Changes a description's text (empty removes it); returns its clip, or null if there's none. */
export function editDescription(db: Db, id: number, text: string): string | null {
  const owner = db
    .prepare("SELECT media_id FROM footage_notes WHERE id = ? AND source = 'description'")
    .get(id);
  const row =
    owner === undefined ? null : parseRow(z.object({ media_id: z.uuid() }), owner, 'note owner');
  if (row === null) {
    return null;
  }
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length === 0) {
    db.prepare('DELETE FROM footage_notes WHERE id = ?').run(id);
  } else {
    db.prepare('UPDATE footage_notes SET text = ? WHERE id = ?').run(clean, id);
  }
  return row.media_id;
}

const HitRow = z.object({
  media_id: z.uuid(),
  source: NoteSourceSchema,
  from_frame: z.number().int(),
  to_frame: z.number().int(),
  text: z.string(),
});

/** Best matches for what was typed (empty for nothing searchable). */
export function searchNotes(db: Db, typed: string, limit = 60): SearchHit[] {
  const query = searchQuery(typed);
  if (query === null) {
    return [];
  }
  return db
    .prepare(
      `SELECT n.media_id, n.source, n.from_frame, n.to_frame, n.text
         FROM footage_search s JOIN footage_notes n ON n.id = s.rowid
        WHERE footage_search MATCH ?
        ORDER BY s.rank, n.media_id, n.from_frame
        LIMIT ?`,
    )
    .all(query, limit)
    .map((raw) => {
      const row = parseRow(HitRow, raw, 'search hit');
      return {
        mediaId: row.media_id,
        source: row.source,
        from: row.from_frame,
        to: row.to_frame,
        text: row.text,
      };
    });
}
