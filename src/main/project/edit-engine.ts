/**
 * The only code that mutates project state. Each command is validated, inverted
 * against the current state, applied and recorded in one transaction. Undo and redo re-validate
 * before replaying, so history can never corrupt the project.
 */
import { describeCommand, EditCommandSchema } from '../../shared/commands/edit-command';
import type {
  EditCommand,
  EditCommandOf,
  EditCommandType,
  EditOrigin,
} from '../../shared/commands/edit-command';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { transaction } from '../db/sqlite';
import type { Db } from '../db/sqlite';
import {
  addToCollectionHandler,
  createCollectionHandler,
  deleteCollectionHandler,
  removeFromCollectionHandler,
  removeMediaHandler,
  renameCollectionHandler,
  restoreMediaHandler,
  setFavouriteHandler,
  setLanguageHandler,
  renameMediaHandler,
  setTagsHandler,
} from '../media/media-commands';
import {
  createRecipeHandler,
  deleteRecipeHandler,
  restoreRecipeHandler,
  updateRecipeHandler,
} from '../recipes/recipe-handlers';
import {
  createSequenceHandler,
  deleteSequenceHandler,
  generateSequenceHandler,
  restoreSequenceHandler,
  updateSequenceHandler,
} from '../timeline/sequence-handlers';
import { timelineHandler } from '../timeline/timeline-handlers';
import type { CommandHandler } from './command-handler';
import {
  firstRedoable,
  lastUndoable,
  pushHistory,
  readProject,
  setUndone,
  updateProjectName,
} from './project-repository';

export type ApplyOutcome = 'applied' | 'no-change';

/** The project being edited: its database and folder (some commands check cached files). */
export interface EditTarget {
  readonly db: Db;
  readonly dir: string;
}

type HandlerTable = { readonly [T in EditCommandType]: CommandHandler<T> };

const renameProjectHandler: CommandHandler<'project.rename'> = {
  validate: () => ok(undefined),
  isNoOp: (db, command) => readProject(db).name === command.name,
  invert: (db) => ({ type: 'project.rename', name: readProject(db).name }),
  execute: (db, command) => {
    updateProjectName(db, command.name);
  },
};

/** One handler per command type — adding a command without a handler is a compile error. */
function handlersFor(target: EditTarget): HandlerTable {
  return {
    'project.rename': renameProjectHandler,
    'media.setFavourite': setFavouriteHandler,
    'media.setLanguage': setLanguageHandler,
    'media.rename': renameMediaHandler,
    'media.setTags': setTagsHandler,
    'collection.create': createCollectionHandler,
    'collection.delete': deleteCollectionHandler,
    'collection.rename': renameCollectionHandler,
    'collection.addMedia': addToCollectionHandler,
    'collection.removeMedia': removeFromCollectionHandler,
    'media.remove': removeMediaHandler,
    'media.restore': restoreMediaHandler(() => target.dir),
    'timeline.addClips': timelineHandler(),
    'timeline.place': timelineHandler(),
    'clip.transform': timelineHandler(),
    'clip.colour': timelineHandler(),
    'clip.opacity': timelineHandler(),
    'clip.transition': timelineHandler(),
    'clip.speed': timelineHandler(),
    'clip.effects': timelineHandler(),
    'clip.audio': timelineHandler(),
    'clip.person': timelineHandler(),
    'timeline.roll': timelineHandler(),
    'timeline.slip': timelineHandler(),
    'text.add': timelineHandler(),
    'text.update': timelineHandler(),
    'text.remove': timelineHandler(),
    'timeline.move': timelineHandler(),
    'timeline.trim': timelineHandler(),
    'timeline.split': timelineHandler(),
    'timeline.delete': timelineHandler(),
    'timeline.cutRanges': timelineHandler(),
    'timeline.setLink': timelineHandler(),
    'track.add': timelineHandler(),
    'track.remove': timelineHandler(),
    'track.update': timelineHandler(),
    'timeline.restore': timelineHandler(),
    'marker.add': timelineHandler(),
    'marker.update': timelineHandler(),
    'marker.remove': timelineHandler(),
    'sequence.create': createSequenceHandler,
    'sequence.update': updateSequenceHandler,
    'sequence.delete': deleteSequenceHandler,
    'sequence.restore': restoreSequenceHandler,
    'sequence.generate': generateSequenceHandler,
    'recipe.create': createRecipeHandler,
    'recipe.update': updateRecipeHandler,
    'recipe.delete': deleteRecipeHandler,
    'recipe.restore': restoreRecipeHandler,
  };
}

function handlerFor<T extends EditCommandType>(table: HandlerTable, type: T): CommandHandler<T> {
  return table[type];
}

function validate(target: EditTarget, command: EditCommand): Result<void> {
  return handlerFor(handlersFor(target), command.type).validate(target.db, command);
}

function execute(target: EditTarget, command: EditCommand): void {
  handlerFor(handlersFor(target), command.type).execute(target.db, command);
}

/** Checks a command against the project as it is now, without applying it. */
export function validateEdit(target: EditTarget, input: unknown): Result<void> {
  const parsed = EditCommandSchema.safeParse(input);
  if (!parsed.success) {
    return err(appError('VALIDATION', parsed.error.issues[0]?.message ?? 'Invalid edit'));
  }
  return validate(target, parsed.data);
}

/** Validates and applies a command (from the user or, later, an approved AI proposal). */
export function applyEdit(
  target: EditTarget,
  input: unknown,
  origin: EditOrigin,
  /** History label, instead of the command's own (e.g. "AI: Tighten the intro"). */
  label?: string,
): Result<ApplyOutcome> {
  const parsed = EditCommandSchema.safeParse(input);
  if (!parsed.success) {
    return err(appError('VALIDATION', parsed.error.issues[0]?.message ?? 'Invalid edit'));
  }
  const command = parsed.data;
  const handler = handlerFor(handlersFor(target), command.type);
  return applyWith(target, handler, command, origin, label);
}

function applyWith<T extends EditCommandType>(
  target: EditTarget,
  handler: CommandHandler<T>,
  command: EditCommandOf<T>,
  origin: EditOrigin,
  label?: string,
): Result<ApplyOutcome> {
  const valid = handler.validate(target.db, command);
  if (!valid.ok) {
    return valid;
  }
  if (handler.isNoOp(target.db, command)) {
    return ok('no-change');
  }
  transaction(target.db, () => {
    const inverse = handler.invert(target.db, command);
    handler.execute(target.db, command);
    pushHistory(target.db, { command, inverse, label: label ?? describeCommand(command) }, origin);
  });
  return ok('applied');
}

export function undo(target: EditTarget): Result<void> {
  const entry = lastUndoable(target.db);
  if (entry === undefined) {
    return err(appError('VALIDATION', 'Nothing to undo'));
  }
  const valid = validate(target, entry.inverse);
  if (!valid.ok) {
    return err(appError('VALIDATION', `Can't undo ${entry.label}: ${valid.error.message}`));
  }
  transaction(target.db, () => {
    execute(target, entry.inverse);
    setUndone(target.db, entry.seq, true);
  });
  return ok(undefined);
}

export function redo(target: EditTarget): Result<void> {
  const entry = firstRedoable(target.db);
  if (entry === undefined) {
    return err(appError('VALIDATION', 'Nothing to redo'));
  }
  const valid = validate(target, entry.command);
  if (!valid.ok) {
    return err(appError('VALIDATION', `Can't redo ${entry.label}: ${valid.error.message}`));
  }
  transaction(target.db, () => {
    execute(target, entry.command);
    setUndone(target.db, entry.seq, false);
  });
  return ok(undefined);
}
