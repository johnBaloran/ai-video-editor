import type {
  EditCommand,
  EditCommandOf,
  EditCommandType,
} from '../../shared/commands/edit-command';
import type { Result } from '../../shared/result';
import type { Db } from '../db/sqlite';

/** How the edit engine applies one command type (ADR-0004). */
export interface CommandHandler<T extends EditCommandType> {
  /** References, ranges and uniqueness checks against the current state. */
  validate(db: Db, command: EditCommandOf<T>): Result<void>;
  /** True when applying would change nothing (no history entry is recorded). */
  isNoOp(db: Db, command: EditCommandOf<T>): boolean;
  /** The command that restores the current state; computed before executing. */
  invert(db: Db, command: EditCommandOf<T>): EditCommand;
  execute(db: Db, command: EditCommandOf<T>): void;
}
