/** SQL access for sequences, tracks and clips. All reads are validated with zod. */
import { PersonParamsSchema } from '../../shared/masks/person';
import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import {
  ClipSchema,
  MarkerSchema,
  DEFAULT_TRACKS,
  SequenceSchema,
  TextItemSchema,
  TransformSchema,
  TransitionSchema,
  SpeedSchema,
  EffectSchema,
  AudioParamsSchema,
  TrackSchema,
} from '../../shared/model/timeline';
import type {
  Sequence,
  SequenceTimeline,
  TimelineSnapshot,
  Track,
} from '../../shared/model/timeline';
import type { ProjectSettings } from '../../shared/model/project';
import type { TimelinePatch } from '../../shared/timeline/patch';
import { ColourParamsSchema } from '../../shared/colour/grade';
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
const MarkerRow = z.object({
  id: z.string(),
  sequence_id: z.string(),
  start: z.number(),
  duration: z.number(),
  note: z.string(),
  colour: z.string(),
});
const ClipRow = z.object({
  id: z.string(),
  track_id: z.string(),
  media_id: z.string(),
  start: z.number(),
  duration: z.number(),
  source_in: z.number(),
  link_id: z.string().nullable(),
  transform_json: z.string().nullable(),
  colour_json: z.string().nullable(),
  opacity: z.number().nullable(),
  transition_json: z.string().nullable(),
  speed_json: z.string().nullable(),
  effects_json: z.string().nullable(),
  audio_json: z.string().nullable(),
  person_json: z.string().nullable(),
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
       WHERE tracks.sequence_id = ? ORDER BY clips.start, clips.id`,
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
        ...(clip.transform_json === null
          ? {}
          : { transform: parseJsonColumn(TransformSchema, clip.transform_json, 'clip transform') }),
        ...(clip.colour_json === null
          ? {}
          : { colour: parseJsonColumn(ColourParamsSchema, clip.colour_json, 'clip colour') }),
        ...(clip.opacity === null ? {} : { opacity: clip.opacity }),
        ...(clip.transition_json === null
          ? {}
          : {
              transition: parseJsonColumn(
                TransitionSchema,
                clip.transition_json,
                'clip transition',
              ),
            }),
        ...(clip.speed_json === null
          ? {}
          : { speed: parseJsonColumn(SpeedSchema, clip.speed_json, 'clip speed') }),
        ...(clip.effects_json === null
          ? {}
          : {
              effects: parseJsonColumn(
                z.array(EffectSchema).min(1).readonly(),
                clip.effects_json,
                'clip effects',
              ),
            }),
        ...(clip.audio_json === null
          ? {}
          : { audio: parseJsonColumn(AudioParamsSchema, clip.audio_json, 'clip sound') }),
        ...(clip.person_json === null
          ? {}
          : { person: parseJsonColumn(PersonParamsSchema, clip.person_json, 'clip person mask') }),
      });
    });
  const markers = db
    .prepare('SELECT * FROM markers WHERE sequence_id = ? ORDER BY start, id')
    .all(sequenceId)
    .map((value) => {
      const marker = parseRow(MarkerRow, value, 'marker');
      return MarkerSchema.parse({
        id: marker.id,
        sequenceId: marker.sequence_id,
        start: marker.start,
        duration: marker.duration,
        note: marker.note,
        colour: marker.colour,
      });
    });
  const texts = db
    .prepare('SELECT text_json FROM texts WHERE sequence_id = ? ORDER BY start, id')
    .all(sequenceId)
    .map((value) =>
      parseJsonColumn(TextItemSchema, parseRow(TextRow, value, 'text').text_json, 'text'),
    );
  return { sequence, tracks, clips, markers, texts };
}

const IdRow = z.object({ id: z.string() });
const TextRow = z.object({ text_json: z.string() });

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
    `INSERT INTO clips (id, track_id, media_id, start, duration, source_in, link_id, transform_json, colour_json, opacity, transition_json, speed_json, effects_json, audio_json, person_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET track_id = excluded.track_id, media_id = excluded.media_id,
       start = excluded.start, duration = excluded.duration, source_in = excluded.source_in,
       link_id = excluded.link_id, transform_json = excluded.transform_json,
       colour_json = excluded.colour_json, opacity = excluded.opacity,
       transition_json = excluded.transition_json, speed_json = excluded.speed_json,
       effects_json = excluded.effects_json, audio_json = excluded.audio_json,
       person_json = excluded.person_json`,
  );
  for (const c of patch.clips.upsert) {
    upsertClip.run(
      c.id,
      c.trackId,
      c.mediaId,
      c.start,
      c.duration,
      c.sourceIn,
      c.linkId,
      c.transform === undefined ? null : JSON.stringify(c.transform),
      c.colour === undefined ? null : JSON.stringify(c.colour),
      c.opacity ?? null,
      c.transition === undefined ? null : JSON.stringify(c.transition),
      c.speed === undefined ? null : JSON.stringify(c.speed),
      c.effects === undefined ? null : JSON.stringify(c.effects),
      c.audio === undefined ? null : JSON.stringify(c.audio),
      c.person === undefined ? null : JSON.stringify(c.person),
    );
  }
  const deleteClip = db.prepare('DELETE FROM clips WHERE id = ?');
  for (const id of patch.clips.remove) {
    deleteClip.run(id);
  }
  const upsertMarker = db.prepare(
    `INSERT INTO markers (id, sequence_id, start, duration, note, colour) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET sequence_id = excluded.sequence_id, start = excluded.start,
       duration = excluded.duration, note = excluded.note, colour = excluded.colour`,
  );
  for (const marker of patch.markers.upsert) {
    upsertMarker.run(
      marker.id,
      marker.sequenceId,
      marker.start,
      marker.duration,
      marker.note,
      marker.colour,
    );
  }
  const deleteMarker = db.prepare('DELETE FROM markers WHERE id = ?');
  for (const id of patch.markers.remove) {
    deleteMarker.run(id);
  }
  const upsertText = db.prepare(
    `INSERT INTO texts (id, sequence_id, track_id, start, duration, text_json) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET sequence_id = excluded.sequence_id, track_id = excluded.track_id,
       start = excluded.start, duration = excluded.duration, text_json = excluded.text_json`,
  );
  for (const text of patch.texts.upsert) {
    upsertText.run(
      text.id,
      text.sequenceId,
      text.trackId,
      text.start,
      text.duration,
      JSON.stringify(text),
    );
  }
  const deleteText = db.prepare('DELETE FROM texts WHERE id = ?');
  for (const id of patch.texts.remove) {
    deleteText.run(id);
  }
  const deleteTrack = db.prepare('DELETE FROM tracks WHERE id = ?');
  for (const id of patch.tracks.remove) {
    deleteTrack.run(id);
  }
}

/** The starting tracks V1, V2, A1, A2 for a new sequence, given their ids. */
export function defaultTracks(sequenceId: string, ids: readonly string[]): Track[] {
  const counts = { video: 0, audio: 0 };
  return DEFAULT_TRACKS.map((track, position) => ({
    id: ids[position] ?? randomUUID(),
    sequenceId,
    kind: track.kind,
    index: counts[track.kind]++,
    name: track.name,
    locked: false,
    hidden: false,
    muted: false,
  }));
}

export function insertSequence(db: Db, sequence: Sequence): void {
  db.prepare('INSERT INTO sequences (id, name, settings_json, created_at) VALUES (?, ?, ?, ?)').run(
    sequence.id,
    sequence.name,
    JSON.stringify({
      frameRate: sequence.frameRate,
      width: sequence.width,
      height: sequence.height,
      sampleRate: sequence.sampleRate,
    }),
    sequence.createdAt,
  );
}

/** Rewrites a sequence's name and settings (its tracks and clips are untouched). */
export function updateSequence(db: Db, sequence: Sequence): void {
  db.prepare('UPDATE sequences SET name = ?, settings_json = ? WHERE id = ?').run(
    sequence.name,
    JSON.stringify({
      frameRate: sequence.frameRate,
      width: sequence.width,
      height: sequence.height,
      sampleRate: sequence.sampleRate,
    }),
    sequence.id,
  );
}

/** Deletes a sequence; its tracks and clips go with it (foreign-key cascade). */
export function deleteSequence(db: Db, sequenceId: string): void {
  db.prepare('DELETE FROM sequences WHERE id = ?').run(sequenceId);
}

export function countSequences(db: Db): number {
  return db.prepare('SELECT id FROM sequences').all().length;
}

/** Ids among `ids` already used by a track or clip anywhere in the project. */
export function usedIds(db: Db, ids: readonly string[]): string[] {
  const track = db.prepare('SELECT 1 FROM tracks WHERE id = ?');
  const clip = db.prepare('SELECT 1 FROM clips WHERE id = ?');
  const sequence = db.prepare('SELECT 1 FROM sequences WHERE id = ?');
  const marker = db.prepare('SELECT 1 FROM markers WHERE id = ?');
  const text = db.prepare('SELECT 1 FROM texts WHERE id = ?');
  return ids.filter(
    (id) =>
      track.get(id) !== undefined ||
      clip.get(id) !== undefined ||
      sequence.get(id) !== undefined ||
      marker.get(id) !== undefined ||
      text.get(id) !== undefined,
  );
}

/** New projects (and projects made before sequences existed) get "Sequence 1" with the default tracks. */
export function ensureDefaultSequence(
  db: Db,
  settings: ProjectSettings,
  now: Date = new Date(),
): void {
  if (db.prepare('SELECT 1 FROM sequences LIMIT 1').get() !== undefined) {
    return;
  }
  const sequenceId = randomUUID();
  insertSequence(db, {
    id: sequenceId,
    name: 'Sequence 1',
    frameRate: settings.frameRate,
    width: settings.width,
    height: settings.height,
    sampleRate: settings.sampleRate,
    createdAt: now.toISOString(),
  });
  writePatch(db, {
    tracks: { upsert: defaultTracks(sequenceId, []), remove: [] },
    clips: { upsert: [], remove: [] },
    markers: { upsert: [], remove: [] },
    texts: { upsert: [], remove: [] },
  });
}

/** Media ids used by any clip (media can't be removed while in use). */
export function mediaInUse(db: Db, mediaIds: readonly string[]): string[] {
  const query = db.prepare('SELECT 1 FROM clips WHERE media_id = ? LIMIT 1');
  return mediaIds.filter((id) => query.get(id) !== undefined);
}
