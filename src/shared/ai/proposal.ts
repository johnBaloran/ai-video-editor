/**
 * AI edit proposals: Claude (through the local bridge) proposes timeline commands with reasons;
 * the user approves, rejects, previews and applies them. Commands are data validated by the app,
 * never run by the assistant.
 */
import { z } from 'zod';

import { CreateRecipeCommandSchema, UpdateRecipeCommandSchema } from '../commands/edit-command';
import {
  CreateSequenceCommandSchema,
  GenerateSequenceCommandSchema,
  UpdateSequenceCommandSchema,
  USER_TIMELINE_COMMAND_SCHEMAS,
} from '../commands/timeline-commands';

/**
 * What an assistant may propose: the user's timeline commands, and creating or changing a recipe
 * (pacing, shot lists). Never internal commands like timeline.restore, deletions, or files.
 */
/**
 * A correction to a clip's transcript (words `start`…`start + count`, which must still read
 * `before`). Not an edit-engine command: the app saves it with the transcript.
 */
export const TranscriptFixCommandSchema = z
  .object({
    type: z.literal('transcript.fix'),
    mediaId: z.uuid(),
    start: z.number().int().min(0),
    count: z.number().int().min(1).max(500),
    before: z.string().max(2000),
    text: z.string().trim().min(1).max(2000),
  })
  .readonly();
export type TranscriptFix = z.infer<typeof TranscriptFixCommandSchema>;

export const ProposableCommandSchema = z.discriminatedUnion('type', [
  ...USER_TIMELINE_COMMAND_SCHEMAS,
  CreateRecipeCommandSchema,
  UpdateRecipeCommandSchema,
  GenerateSequenceCommandSchema,
  CreateSequenceCommandSchema,
  UpdateSequenceCommandSchema,
  TranscriptFixCommandSchema,
]);
export type ProposableCommand = z.infer<typeof ProposableCommandSchema>;
/**
 * Project-level changes (applied one by one, checked by the edit engine): recipes, new sequences
 * (blank or generated from a recipe) and sequence settings (size, frame rate, name).
 */
export type ProjectCommand = Extract<
  ProposableCommand,
  {
    type:
      | 'recipe.create'
      | 'recipe.update'
      | 'sequence.generate'
      | 'sequence.create'
      | 'sequence.update';
  }
>;
export type TimelineProposable = Exclude<ProposableCommand, ProjectCommand | TranscriptFix>;

export function isTranscriptFix(command: ProposableCommand): command is TranscriptFix {
  return command.type === 'transcript.fix';
}

export function isProjectCommand(command: ProposableCommand): command is ProjectCommand {
  return (
    command.type === 'recipe.create' ||
    command.type === 'recipe.update' ||
    command.type === 'sequence.generate' ||
    command.type === 'sequence.create' ||
    command.type === 'sequence.update'
  );
}

export const ProposalInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    explanation: z.string().trim().max(2000),
    /** Alternatives share a group (e.g. "Colour treatment"): applying one closes the others. */
    group: z.string().trim().min(1).max(60).optional(),
    items: z
      .array(
        z
          .object({
            /** Checked against ProposableCommandSchema item by item, so errors can be reported per item. */
            command: z.unknown(),
            why: z.string().trim().max(500),
          })
          .readonly(),
      )
      .min(1)
      .max(50)
      .readonly(),
  })
  .readonly();
export type ProposalInput = z.infer<typeof ProposalInputSchema>;

export const ITEM_STATES = ['pending', 'approved', 'rejected', 'applied'] as const;
export const ProposalItemSchema = z
  .object({
    id: z.string(),
    why: z.string(),
    /** What kind of change ("Move Clips"). */
    label: z.string(),
    /** Which clips it touches, in words. */
    affects: z.string(),
    command: ProposableCommandSchema,
    state: z.enum(ITEM_STATES),
  })
  .readonly();
export type ProposalItem = z.infer<typeof ProposalItemSchema>;

export const ProposalSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    explanation: z.string(),
    group: z.string().nullable(),
    /** Timeline edits to one sequence, or recipe changes (applied one by one). */
    kind: z.enum(['timeline', 'project', 'transcript']),
    /** The sequence a timeline proposal edits (null for recipe changes). */
    sequenceId: z.uuid().nullable(),
    createdAt: z.string(),
    /** `superseded`: another option in its group was applied. */
    status: z.enum(['pending', 'applied', 'rejected', 'superseded']),
    items: z.array(ProposalItemSchema).readonly(),
  })
  .readonly();
export type Proposal = z.infer<typeof ProposalSchema>;
