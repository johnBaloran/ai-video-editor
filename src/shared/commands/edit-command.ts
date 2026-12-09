/**
 * Edit commands (ADR-0004). Every project mutation is one of these; the same schema will be the
 * basis of the AI tool schema in Phase 7. Add new variants here — exhaustive switches elsewhere
 * will then fail to compile until they handle them.
 */
import { z } from 'zod';

import { ProjectNameSchema } from '../model/project';

export const RenameProjectCommandSchema = z
  .object({
    type: z.literal('project.rename'),
    name: ProjectNameSchema,
  })
  .readonly();

export const EditCommandSchema = z.discriminatedUnion('type', [RenameProjectCommandSchema]);
export type EditCommand = z.infer<typeof EditCommandSchema>;

export const EDIT_ORIGINS = ['user', 'ai'] as const;
export type EditOrigin = (typeof EDIT_ORIGINS)[number];

export type EditCommandType = EditCommand['type'];

/** Maps each command type to its variant, e.g. EditCommandOf<'project.rename'>. */
export type EditCommandOf<T extends EditCommandType> = Extract<EditCommand, { type: T }>;

/** Short human labels for menus and history ("Undo Rename Project"). Missing type = compile error. */
const COMMAND_LABELS: Readonly<Record<EditCommandType, string>> = {
  'project.rename': 'Rename Project',
};

export function describeCommand(command: EditCommand): string {
  return COMMAND_LABELS[command.type];
}
