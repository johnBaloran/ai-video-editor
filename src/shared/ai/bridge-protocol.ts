/**
 * The local protocol between the app and its Claude Code bridge: one JSON object per line over a
 * private Unix socket. Every request carries the access token and is validated by the app.
 */
import { z } from 'zod';

import { ProposalInputSchema } from './proposal';

const Token = z.string().length(64);
/** Frames Claude can look at in one request (small JPEGs, long side 512). */
export const MAX_FRAMES = 12;
const Id = z.number().int().min(0);

export const BridgeRequestSchema = z.discriminatedUnion('method', [
  z.object({ id: Id, token: Token, method: z.literal('project') }).strict(),
  z.object({ id: Id, token: Token, method: z.literal('media') }).strict(),
  z.object({ id: Id, token: Token, method: z.literal('mediaDetails'), mediaId: z.uuid() }).strict(),
  /** Still frames from a clip: at given frames (the media's own rate), or `count` spread evenly. */
  z
    .object({
      id: Id,
      token: Token,
      method: z.literal('frames'),
      mediaId: z.uuid(),
      at: z.array(z.number().int().min(0)).min(1).max(MAX_FRAMES).optional(),
      count: z.number().int().min(1).max(MAX_FRAMES).optional(),
    })
    .strict(),
  z.object({ id: Id, token: Token, method: z.literal('timeline'), sequenceId: z.uuid() }).strict(),
  z
    .object({ id: Id, token: Token, method: z.literal('search'), query: z.string().max(200) })
    .strict(),
  z.object({ id: Id, token: Token, method: z.literal('commands') }).strict(),
  z.object({ id: Id, token: Token, method: z.literal('style') }).strict(),
  z.object({ id: Id, token: Token, method: z.literal('references') }).strict(),
  z.object({ id: Id, token: Token, method: z.literal('recipes') }).strict(),
  z.object({ id: Id, token: Token, method: z.literal('music'), mediaId: z.uuid() }).strict(),
  z.object({ id: Id, token: Token, method: z.literal('notes'), sequenceId: z.uuid() }).strict(),
  z
    .object({ id: Id, token: Token, method: z.literal('propose'), proposal: ProposalInputSchema })
    .strict(),
  z.object({ id: Id, token: Token, method: z.literal('proposal'), proposalId: z.uuid() }).strict(),
  /** A job Claude asks for (checked by the app against JobRequestSchema). */
  z
    .object({
      id: Id,
      token: Token,
      method: z.literal('job'),
      request: z.record(z.string(), z.unknown()),
      why: z.string().max(500),
    })
    .strict(),
  z.object({ id: Id, token: Token, method: z.literal('jobStatus'), requestId: z.uuid() }).strict(),
  z
    .object({
      id: Id,
      token: Token,
      method: z.literal('proposeSequence'),
      recipeId: z.uuid(),
      musicMediaId: z.uuid().nullable(),
      musicStartSeconds: z.number().min(0).max(36_000).nullable().default(null),
      lengthSeconds: z.number().min(1).max(3600).nullable().default(null),
      fadeOutSeconds: z.number().min(0).max(30).default(0),
      title: z.string().trim().min(1).max(120),
      why: z.string().trim().max(500),
    })
    .strict(),
]);
export type BridgeRequest = z.infer<typeof BridgeRequestSchema>;
export type BridgeMethod = BridgeRequest['method'];

export const BridgeResponseSchema = z.union([
  z.object({ id: Id, ok: z.literal(true), value: z.unknown() }),
  z.object({
    id: Id,
    ok: z.literal(false),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);
export type BridgeResponse = z.infer<typeof BridgeResponseSchema>;

/** Largest request line accepted (a proposal of 50 commands fits easily). */
export const MAX_LINE_BYTES = 1_000_000;
