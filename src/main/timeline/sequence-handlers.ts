/** Edit-command handlers for sequences: create, change settings, delete and restore. */
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { checkTimeline } from '../../shared/timeline/invariants';
import type { SequenceTimeline } from '../../shared/model/timeline';
import { rationalEquals } from '../../shared/time';
import type { Db } from '../db/sqlite';
import type { CommandHandler } from '../project/command-handler';
import { mediaLookupFor } from './timeline-handlers';
import {
  countSequences,
  defaultTracks,
  deleteSequence,
  insertSequence,
  loadSequence,
  updateSequence,
  usedIds,
  writePatch,
} from './timeline-repository';

const SAMPLE_RATE = 48_000;

function requireUnused(db: Db, ids: readonly string[]): Result<void> {
  return new Set(ids).size !== ids.length || usedIds(db, ids).length > 0
    ? err(appError('VALIDATION', 'That sequence (or one of its tracks) already exists'))
    : ok(undefined);
}

export const createSequenceHandler: CommandHandler<'sequence.create'> = {
  validate: (db, command) => requireUnused(db, [command.sequenceId, ...command.trackIds]),
  isNoOp: () => false,
  invert: (_db, command) => ({ type: 'sequence.delete', sequenceId: command.sequenceId }),
  execute: (db, command) => {
    insertSequence(db, {
      id: command.sequenceId,
      name: command.name,
      frameRate: command.frameRate,
      width: command.width,
      height: command.height,
      sampleRate: SAMPLE_RATE,
      createdAt: new Date().toISOString(),
    });
    writePatch(db, {
      tracks: { upsert: defaultTracks(command.sequenceId, command.trackIds), remove: [] },
      clips: { upsert: [], remove: [] },
      markers: { upsert: [], remove: [] },
      texts: { upsert: [], remove: [] },
    });
  },
};

export const updateSequenceHandler: CommandHandler<'sequence.update'> = {
  validate: (db, command) => {
    const current = loadSequence(db, command.sequenceId);
    if (current === undefined) {
      return err(appError('NOT_FOUND', 'That sequence no longer exists'));
    }
    const rateChanges =
      command.frameRate !== undefined &&
      !rationalEquals(command.frameRate, current.sequence.frameRate);
    return rateChanges && current.clips.length > 0
      ? err(
          appError(
            'VALIDATION',
            'The frame rate can only change while the sequence is empty (clip positions are counted in its frames).',
          ),
        )
      : ok(undefined);
  },
  isNoOp: (db, command) => {
    const current = loadSequence(db, command.sequenceId)?.sequence;
    return (
      current !== undefined &&
      (command.name === undefined || command.name === current.name) &&
      (command.frameRate === undefined || rationalEquals(command.frameRate, current.frameRate)) &&
      (command.width === undefined || command.width === current.width) &&
      (command.height === undefined || command.height === current.height)
    );
  },
  invert: (db, command) => {
    const current = loadSequence(db, command.sequenceId)?.sequence;
    if (current === undefined) {
      throw new Error('Sequence vanished after validation');
    }
    return {
      type: 'sequence.update',
      sequenceId: current.id,
      name: current.name,
      frameRate: current.frameRate,
      width: current.width,
      height: current.height,
    };
  },
  execute: (db, command) => {
    const current = loadSequence(db, command.sequenceId)?.sequence;
    if (current === undefined) {
      throw new Error('Sequence vanished after validation');
    }
    updateSequence(db, {
      ...current,
      name: command.name ?? current.name,
      frameRate: command.frameRate ?? current.frameRate,
      width: command.width ?? current.width,
      height: command.height ?? current.height,
    });
  },
};

export const deleteSequenceHandler: CommandHandler<'sequence.delete'> = {
  validate: (db, command) => {
    if (loadSequence(db, command.sequenceId) === undefined) {
      return err(appError('NOT_FOUND', 'That sequence no longer exists'));
    }
    return countSequences(db) <= 1
      ? err(appError('VALIDATION', 'A project needs at least one sequence'))
      : ok(undefined);
  },
  isNoOp: () => false,
  invert: (db, command) => {
    const current = loadSequence(db, command.sequenceId);
    if (current === undefined) {
      throw new Error('Sequence vanished after validation');
    }
    return { type: 'sequence.restore', ...current };
  },
  execute: (db, command) => {
    deleteSequence(db, command.sequenceId);
  },
};

/** Puts a complete sequence (with its tracks, clips and markers) into the project. */
function validateInsert(db: Db, timeline: SequenceTimeline): Result<void> {
  const unused = requireUnused(db, [
    timeline.sequence.id,
    ...timeline.tracks.map((track) => track.id),
    ...timeline.clips.map((clip) => clip.id),
    ...timeline.markers.map((marker) => marker.id),
  ]);
  return unused.ok ? checkTimeline(timeline, mediaLookupFor(db)) : unused;
}

function executeInsert(db: Db, timeline: SequenceTimeline): void {
  insertSequence(db, timeline.sequence);
  writePatch(db, {
    tracks: { upsert: timeline.tracks, remove: [] },
    clips: { upsert: timeline.clips, remove: [] },
    markers: { upsert: timeline.markers, remove: [] },
    texts: { upsert: timeline.texts, remove: [] },
  });
}

export const restoreSequenceHandler: CommandHandler<'sequence.restore'> = {
  validate: (db, command) => validateInsert(db, command),
  isNoOp: () => false,
  invert: (_db, command) => ({ type: 'sequence.delete', sequenceId: command.sequence.id }),
  execute: (db, command) => {
    executeInsert(db, command);
  },
};

export const generateSequenceHandler: CommandHandler<'sequence.generate'> = {
  validate: (db, command) => validateInsert(db, command),
  isNoOp: () => false,
  invert: (_db, command) => ({ type: 'sequence.delete', sequenceId: command.sequence.id }),
  execute: (db, command) => {
    executeInsert(db, command);
  },
};
