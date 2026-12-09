/** SQL access for sequences, tracks and clips. All reads are validated with zod. */
import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import {
  ClipSchema,
  DEFAULT_TRACKS,
  SequenceSchema,
  TrackSchema,
} from '../../shared/model/timeline';
import type { SequenceTimeline, TimelineSnapshot } from '../../shared/model/timeline';
import type { ProjectSettings } from '../../shared/model/project';
import type { TimelinePatch } from '../../shared/timeline/patch';
import { RationalSchema } from '../../shared/time';
import { parseJsonColumn, parseRow } from '../db/sqlite';
import type { Db } from '../db/sqlite';

const SequenceRow = z.object({
  id: z.string(),
  name: z.string(),
  settings_json: z.string(),
  created_at: z.string(),
});
const SequenceSettings = z.object({
  frameRate: RationalSchema,
  width: z.number(),
  height: z.number(),
  sampleRate: z.number(),
});
const TrackRow = z.object({
  id: z.string(),
  sequence_id: z.string(),
  kind: z.string(),
  idx: z.number(),
  name: z.string(),
  locked: z.number(),
  hidden: z.number(),
  muted: z.number(),
});
const ClipRow = z.object({
  id: z.string(),
  track_id: z.string(),
  media_id: z.string(),
  start: z.number(),
  duration: z.number(),
  source_in: z.number(),
  link_id: z.string().nullable(),
});

export function loadSequence(db: Db, sequenceId: string): SequenceTimeline | undefined {
  const raw = db.prepare('SELECT * FROM sequences WHERE id = ?').get(sequenceId);
  if (raw === undefined) {
    return undefined;
  }
  const row = parseRow(SequenceRow, raw, 'sequence');
  const settings = parseJsonColumn(SequenceSettings, row.settings_json, 'sequence settings');
  const sequence = SequenceSchema.parse({
    id: row.id,
    name: row.name,
    ...settings,
    createdAt: row.created_at,
  });
  const tracks = db
    .prepare('SELECT * FROM tracks WHERE sequence_id = ? ORDER BY kind, idx')
    .all(sequenceId)
    .map((value) => {
      const track = parseRow(TrackRow, value, 'track');
      return TrackSchema.parse({
        id: track.id,
        sequenceId: track.sequence_id,
        kind: track.kind,
        index: track.idx,
        name: track.name,
        locked: track.locked === 1,
        hidden: track.hidden === 1,
        muted: track.muted === 1,
      });
    });
  const clips = db
    .prepare(
      `SELECT clips.* FROM clips JOIN tracks ON tracks.id = clips.track_id
       WHERE tracks.sequence_id = ? ORDER BY clips.start`,
    )
    .all(sequenceId)
    .map((value) => {
      const clip = parseRow(ClipRow, value, 'clip');
      return ClipSchema.parse({
        id: clip.id,
        trackId: clip.track_id,
        mediaId: clip.media_id,
        start: clip.start,
        duration: clip.duration,
        sourceIn: clip.source_in,
        linkId: clip.link_id,
      });
    });
  return { sequence, tracks, clips };
}

const IdRow = z.object({ id: z.string() });

export function timelineSnapshot(db: Db): TimelineSnapshot {
  const ids = db
    .prepare('SELECT id FROM sequences ORDER BY created_at, id')
    .all()
    .map((raw) => parseRow(IdRow, raw, 'sequence id').id);
  return {
    sequences: ids.flatMap((id) => {
      const sequence = loadSequence(db, id);
      return sequence === undefined ? [] : [sequence];
    }),
  };
}

/** Writes a patch (caller provides the transaction). Order keeps foreign keys satisfied. */
export function writePatch(db: Db, patch: TimelinePatch): void {
  const upsertTrack = db.prepare(
    `INSERT INTO tracks (id, sequence_id, kind, idx, name, locked, hidden, muted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET sequence_id = excluded.sequence_id, kind = excluded.kind,
       idx = excluded.idx, name = excluded.name, locked = excluded.locked,
       hidden = excluded.hidden, muted = excluded.muted`,
  );
  for (const t of patch.tracks.upsert) {
    upsertTrack.run(
      t.id,
      t.sequenceId,
      t.kind,
      t.index,
      t.name,
      Number(t.locked),
      Number(t.hidden),
      Number(t.muted),
    );
  }
  const upsertClip = db.prepare(
    `INSERT INTO clips (id, track_id, media_id, start, duration, source_in, link_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET track_id = excluded.track_id, media_id = excluded.media_id,
       start = excluded.start, duration = excluded.duration, source_in = excluded.source_in,
       link_id = excluded.link_id`,
  );
  for (const c of patch.clips.upsert) {
    upsertClip.run(c.id, c.trackId, c.mediaId, c.start, c.duration, c.sourceIn, c.linkId);
  }
  const deleteClip = db.prepare('DELETE FROM clips WHERE id = ?');
  for (const id of patch.clips.remove) {
    deleteClip.run(id);
  }
  const deleteTrack = db.prepare('DELETE FROM tracks WHERE id = ?');
  for (const id of patch.tracks.remove) {
    deleteTrack.run(id);
  }
}

/** New projects (and projects from before Phase 3) get "Sequence 1" with the default tracks. */
export function ensureDefaultSequence(
  db: Db,
  settings: ProjectSettings,
  now: Date = new Date(),
): void {
  if (db.prepare('SELECT 1 FROM sequences LIMIT 1').get() !== undefined) {
    return;
  }
  const sequenceId = randomUUID();
  db.prepare('INSERT INTO sequences (id, name, settings_json, created_at) VALUES (?, ?, ?, ?)').run(
    sequenceId,
    'Sequence 1',
    JSON.stringify({
      frameRate: settings.frameRate,
      width: settings.width,
      height: settings.height,
      sampleRate: settings.sampleRate,
    }),
    now.toISOString(),
  );
  const counts = { video: 0, audio: 0 };
  writePatch(db, {
    tracks: {
      upsert: DEFAULT_TRACKS.map((track) => ({
        id: randomUUID(),
        sequenceId,
        kind: track.kind,
        index: counts[track.kind]++,
        name: track.name,
        locked: false,
        hidden: false,
        muted: false,
      })),
      remove: [],
    },
    clips: { upsert: [], remove: [] },
  });
}

/** Media ids used by any clip (media can't be removed while in use). */
export function mediaInUse(db: Db, mediaIds: readonly string[]): string[] {
  const query = db.prepare('SELECT 1 FROM clips WHERE media_id = ? LIMIT 1');
  return mediaIds.filter((id) => query.get(id) !== undefined);
}
