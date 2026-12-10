/**
 * Timeline patches: the exact difference between two states of one sequence. Every timeline
 * command's inverse is the patch from its result back to the state before it, so undo restores
 * clips and tracks record-for-record.
 */
import { z } from 'zod';

import { ClipSchema, MarkerSchema, TextItemSchema, TrackSchema } from '../model/timeline';
import type { Clip, Marker, SequenceTimeline, Track } from '../model/timeline';

const MAX_PATCH = 100_000;

export const TimelinePatchSchema = z
  .object({
    tracks: z
      .object({
        upsert: z.array(TrackSchema).max(MAX_PATCH).readonly(),
        remove: z.array(z.uuid()).max(MAX_PATCH).readonly(),
      })
      .readonly(),
    clips: z
      .object({
        upsert: z.array(ClipSchema).max(MAX_PATCH).readonly(),
        remove: z.array(z.uuid()).max(MAX_PATCH).readonly(),
      })
      .readonly(),
    markers: z
      .object({
        upsert: z.array(MarkerSchema).max(MAX_PATCH).readonly(),
        remove: z.array(z.uuid()).max(MAX_PATCH).readonly(),
      })
      .readonly(),
    /** Absent in history saved before text existed. */
    texts: z
      .object({
        upsert: z.array(TextItemSchema).max(MAX_PATCH).readonly(),
        remove: z.array(z.uuid()).max(MAX_PATCH).readonly(),
      })
      .readonly()
      .default({ upsert: [], remove: [] }),
  })
  .readonly();
export type TimelinePatch = z.infer<typeof TimelinePatchSchema>;

function sameTrack(a: Track, b: Track): boolean {
  return (
    a.sequenceId === b.sequenceId &&
    a.kind === b.kind &&
    a.index === b.index &&
    a.name === b.name &&
    a.locked === b.locked &&
    a.hidden === b.hidden &&
    a.muted === b.muted
  );
}

/**
 * Every field of the two clips is equal (nested values included, key order ignored), so a field
 * added to clips later is compared without anyone remembering to list it here.
 */
export function sameClip(a: Clip, b: Clip): boolean {
  return canonical(a) === canonical(b);
}

/** JSON with object keys sorted and undefined fields dropped, for order-independent comparison. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) {
      return inner;
    }
    return Object.fromEntries(
      Object.entries(inner)
        .filter(([, field]) => field !== undefined)
        .sort(([x], [y]) => x.localeCompare(y)),
    );
  });
}

function sameMarker(a: Marker, b: Marker): boolean {
  return (
    a.sequenceId === b.sequenceId &&
    a.start === b.start &&
    a.duration === b.duration &&
    a.note === b.note &&
    a.colour === b.colour
  );
}

function diffRecords<T extends { readonly id: string }>(
  from: readonly T[],
  to: readonly T[],
  same: (a: T, b: T) => boolean,
): { upsert: T[]; remove: string[] } {
  const before = new Map(from.map((record) => [record.id, record]));
  const after = new Set(to.map((record) => record.id));
  const upsert = to.filter((record) => {
    const previous = before.get(record.id);
    return previous === undefined || !same(previous, record);
  });
  const remove = from.filter((record) => !after.has(record.id)).map((record) => record.id);
  return { upsert, remove };
}

/** The patch that turns `from` into `to` (same sequence). */
export function diffTimeline(from: SequenceTimeline, to: SequenceTimeline): TimelinePatch {
  return {
    tracks: diffRecords(from.tracks, to.tracks, sameTrack),
    clips: diffRecords(from.clips, to.clips, sameClip),
    markers: diffRecords(from.markers, to.markers, sameMarker),
    texts: diffRecords(from.texts, to.texts, (a, b) => canonical(a) === canonical(b)),
  };
}

export function isEmptyPatch(patch: TimelinePatch): boolean {
  return (
    patch.tracks.upsert.length === 0 &&
    patch.tracks.remove.length === 0 &&
    patch.clips.upsert.length === 0 &&
    patch.clips.remove.length === 0 &&
    patch.markers.upsert.length === 0 &&
    patch.markers.remove.length === 0 &&
    patch.texts.upsert.length === 0 &&
    patch.texts.remove.length === 0
  );
}

function applyRecords<T extends { readonly id: string }>(
  records: readonly T[],
  change: { readonly upsert: readonly T[]; readonly remove: readonly string[] },
): T[] {
  const removed = new Set(change.remove);
  const byId = new Map(records.filter((r) => !removed.has(r.id)).map((r) => [r.id, r]));
  for (const record of change.upsert) {
    byId.set(record.id, record);
  }
  return [...byId.values()];
}

export function applyPatch(state: SequenceTimeline, patch: TimelinePatch): SequenceTimeline {
  return {
    sequence: state.sequence,
    tracks: applyRecords(state.tracks, patch.tracks),
    clips: applyRecords(state.clips, patch.clips),
    markers: applyRecords(state.markers, patch.markers),
    texts: applyRecords(state.texts, patch.texts),
  };
}
