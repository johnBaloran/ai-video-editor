/** The optional Claude assistant: whether it's on and whether a key is saved (never the key). */
import { z } from 'zod';

/** An Anthropic API key as pasted (spaces around it are dropped). */
export const ApiKeySchema = z
  .string()
  .trim()
  .regex(/^sk-ant-[A-Za-z0-9_-]{20,300}$/, 'That doesn’t look like an Anthropic API key');

export const AiStatusSchema = z
  .object({
    /** AI features are on (off by default; the app works fully without them). */
    enabled: z.boolean(),
    hasKey: z.boolean(),
    /** The key's last four characters, to recognise it — the key itself never leaves main. */
    hint: z.string().max(4).nullable(),
    /** macOS can encrypt the key (Keychain); if not, keys can't be saved. */
    encryptionAvailable: z.boolean(),
  })
  .readonly();
export type AiStatus = z.infer<typeof AiStatusSchema>;

export const BridgeStatusSchema = z
  .object({
    /** The user allows Claude Code to connect (off by default). */
    enabled: z.boolean(),
    /** The app's private socket is open. */
    listening: z.boolean(),
    /** The command that registers the bridge with Claude Code. */
    command: z.string(),
  })
  .readonly();
export type BridgeStatus = z.infer<typeof BridgeStatusSchema>;
