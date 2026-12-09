/**
 * The only code that mutates project state (ADR-0004). Each command is validated, inverted
 * against the current state, applied and recorded in one transaction.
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
  firstRedoable,
  lastUndoable,
  pushHistory,
  readProject,
  setUndone,
  updateProjectName,
} from './project-repository';

export type ApplyOutcome = 'applied' | 'no-change';

interface CommandHandler<T extends EditCommandType> {
  /** True when applying would change nothing (no history entry is recorded). */
  isNoOp(db: Db, command: EditCommandOf<T>): boolean;
  /** The command that restores the current state; computed before executing. */
  invert(db: Db, command: EditCommandOf<T>): EditCommand;
  execute(db: Db, command: EditCommandOf<T>): void;
}

/** One handler per command type — adding a command without a handler is a compile error. */
const HANDLERS: { readonly [T in EditCommandType]: CommandHandler<T> } = {
  'project.rename': {
    isNoOp: (db, command) => readProject(db).name === command.name,
    invert: (db) => ({ type: 'project.rename', name: readProject(db).name }),
    execute: (db, command) => {
      updateProjectName(db, command.name);
    },
  },
};

function handlerFor<T extends EditCommandType>(type: T): CommandHandler<T> {
  return HANDLERS[type];
}

function execute(db: Db, command: EditCommand): void {
  handlerFor(command.type).execute(db, command);
}

/** Validates and applies a command (from the user or, later, an approved AI proposal). */
export function applyEdit(db: Db, input: unknown, origin: EditOrigin): Result<ApplyOutcome> {
  const parsed = EditCommandSchema.safeParse(input);
  if (!parsed.success) {
    return err(appError('VALIDATION', parsed.error.issues[0]?.message ?? 'Invalid edit'));
  }
  const command = parsed.data;
  const handler = handlerFor(command.type);
  if (handler.isNoOp(db, command)) {
    return ok('no-change');
  }
  transaction(db, () => {
    const inverse = handler.invert(db, command);
    handler.execute(db, command);
    pushHistory(db, { command, inverse, label: describeCommand(command) }, origin);
  });
  return ok('applied');
}

export function undo(db: Db): Result<void> {
  const entry = lastUndoable(db);
  if (entry === undefined) {
    return err(appError('VALIDATION', 'Nothing to undo'));
  }
  transaction(db, () => {
    execute(db, entry.inverse);
    setUndone(db, entry.seq, true);
  });
  return ok(undefined);
}

export function redo(db: Db): Result<void> {
  const entry = firstRedoable(db);
  if (entry === undefined) {
    return err(appError('VALIDATION', 'Nothing to redo'));
  }
  transaction(db, () => {
    execute(db, entry.command);
    setUndone(db, entry.seq, false);
  });
  return ok(undefined);
}
