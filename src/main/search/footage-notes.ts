/** Footage notes in the project database, and searching them (FTS5). */
import { z } from 'zod';

import { searchQuery } from '../../shared/analysis/search';
import type { FootageNote, NoteSource, SearchHit } from '../../shared/analysis/search';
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
