/**
 * AI edit proposals: Claude (through the local bridge) proposes timeline commands with reasons;
 * the user approves, rejects, previews and applies them. Commands are data validated by the app,
 * never run by the assistant.
 */
import { z } from 'zod';

import { USER_TIMELINE_COMMAND_SCHEMAS } from '../commands/timeline-commands';

/** The timeline commands an assistant may propose (never internal ones like timeline.restore). */
export const ProposableCommandSchema = z.discriminatedUnion('type', USER_TIMELINE_COMMAND_SCHEMAS);
export type ProposableCommand = z.infer<typeof ProposableCommandSchema>;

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
    sequenceId: z.uuid(),
    createdAt: z.string(),
    /** `superseded`: another option in its group was applied. */
    status: z.enum(['pending', 'applied', 'rejected', 'superseded']),
    items: z.array(ProposalItemSchema).readonly(),
  })
  .readonly();
export type Proposal = z.infer<typeof ProposalSchema>;
