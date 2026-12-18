/**
 * One edit-engine handler for every timeline command: it runs the shared pure edit, and the
 * inverse is the exact patch back to the previous state.
 */
import type { EditCommand } from '../../shared/commands/edit-command';
import type { TimelineCommand, TimelineCommandType } from '../../shared/commands/timeline-commands';
import { appError } from '../../shared/errors';
import type { SequenceTimeline } from '../../shared/model/timeline';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { applyTimelineCommand } from '../../shared/timeline/edit';
import { mediaFacts } from '../../shared/timeline/media-facts';
import type { MediaFacts } from '../../shared/timeline/media-facts';
import { diffTimeline, isEmptyPatch } from '../../shared/timeline/patch';
import type { Db } from '../db/sqlite';
import { getMediaRecord } from '../media/media-repository';
import type { CommandHandler } from '../project/command-handler';
import { loadSequence, writePatch } from './timeline-repository';

interface Outcome {
  readonly before: SequenceTimeline;
  readonly after: SequenceTimeline;
}

/** Media facts read from the project database (cached for one edit). */
export function mediaLookupFor(db: Db): (mediaId: string) => MediaFacts | undefined {
  const cache = new Map<string, MediaFacts | undefined>();
  return (mediaId) => {
    if (!cache.has(mediaId)) {
      const record = getMediaRecord(db, mediaId);
      cache.set(
        mediaId,
        record === undefined ? undefined : mediaFacts(record.id, record.info, record.role),
      );
    }
    return cache.get(mediaId);
  };
}

/** Narrows to the timeline commands (a switch, so no cast is needed). */
function asTimelineCommand(command: EditCommand): TimelineCommand | null {
  switch (command.type) {
    case 'timeline.addClips':
    case 'timeline.place':
    case 'clip.transform':
    case 'clip.colour':
    case 'clip.opacity':
    case 'clip.transition':
    case 'clip.speed':
    case 'clip.effects':
    case 'clip.audio':
    case 'clip.person':
    case 'timeline.roll':
    case 'timeline.slip':
    case 'text.add':
    case 'text.update':
    case 'text.remove':
    case 'timeline.move':
    case 'timeline.trim':
    case 'timeline.split':
    case 'timeline.delete':
    case 'timeline.cutRanges':
    case 'timeline.setLink':
    case 'track.add':
    case 'track.remove':
    case 'track.update':
    case 'timeline.restore':
    case 'marker.add':
    case 'marker.update':
    case 'marker.remove':
      return command;
    case 'project.rename':
    case 'media.setFavourite':
    case 'media.setLanguage':
    case 'media.rename':
    case 'media.setTags':
    case 'collection.create':
    case 'collection.delete':
    case 'collection.rename':
    case 'collection.addMedia':
    case 'collection.removeMedia':
    case 'media.remove':
    case 'media.restore':
    case 'sequence.create':
    case 'sequence.update':
    case 'sequence.delete':
    case 'sequence.restore':
    case 'sequence.generate':
    case 'recipe.create':
    case 'recipe.update':
    case 'recipe.delete':
    case 'recipe.restore':
      return null;
  }
}

function compute(db: Db, input: EditCommand): Result<Outcome> {
  const command = asTimelineCommand(input);
  if (command === null) {
    return err(appError('INTERNAL', `${input.type} is not a timeline command`));
  }
  const before = loadSequence(db, command.sequenceId);
  if (before === undefined) {
    return err(appError('NOT_FOUND', 'That sequence no longer exists'));
  }
  const after = applyTimelineCommand(before, command, mediaLookupFor(db));
  return after.ok ? ok({ before, after: after.value }) : after;
}

function computeOrThrow(db: Db, command: EditCommand): Outcome {
  const outcome = compute(db, command);
  if (!outcome.ok) {
    throw new Error(`Timeline edit failed after validation: ${outcome.error.message}`);
  }
  return outcome.value;
}

/** The handler for one timeline command type (all share the same implementation). */
export function timelineHandler<T extends TimelineCommandType>(): CommandHandler<T> {
  return {
    validate: (db, command) => {
      const outcome = compute(db, command);
      return outcome.ok ? ok(undefined) : outcome;
    },
    isNoOp: (db, command) => {
      const { before, after } = computeOrThrow(db, command);
      return isEmptyPatch(diffTimeline(before, after));
    },
    invert: (db, command) => {
      const { before, after } = computeOrThrow(db, command);
      return {
        type: 'timeline.restore',
        sequenceId: before.sequence.id,
        patch: diffTimeline(after, before),
      };
    },
    execute: (db, command) => {
      const { before, after } = computeOrThrow(db, command);
      writePatch(db, diffTimeline(before, after));
    },
  };
}
