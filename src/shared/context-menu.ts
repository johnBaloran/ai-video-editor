/**
 * Right-click menus: the renderer describes the items, main shows them as a native macOS menu and
 * answers with the chosen item's id. Items only name actions the renderer already has (the same
 * ones as shortcuts and buttons), so a menu never opens a new way to change the project.
 */
import { z } from 'zod';

/** Electron accelerator text, shown beside the item (e.g. "CmdOrCtrl+K", "Shift+Backspace"). */
const AcceleratorSchema = z
  .string()
  .max(40)
  .regex(/^[A-Za-z0-9+=\-[\]\\,./;'` ]+$/, 'Not a shortcut');

export const ContextMenuItemSchema = z
  .object({
    kind: z.literal('item'),
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(120),
    accelerator: AcceleratorSchema.nullable(),
    /** Why it can't be used right now (null: it can) — shown as the item's tooltip. */
    disabledReason: z.string().min(1).max(200).nullable(),
    /** A tick beside the item (null: not a toggle). */
    checked: z.boolean().nullable(),
  })
  .readonly();
export type ContextMenuItem = z.infer<typeof ContextMenuItemSchema>;

const SeparatorSchema = z.object({ kind: z.literal('separator') }).readonly();

export const ContextSubmenuSchema = z
  .object({
    kind: z.literal('submenu'),
    label: z.string().min(1).max(120),
    items: z
      .array(z.union([ContextMenuItemSchema, SeparatorSchema]))
      .min(1)
      .max(40)
      .readonly(),
  })
  .readonly();

export const ContextMenuEntrySchema = z.union([
  ContextMenuItemSchema,
  SeparatorSchema,
  ContextSubmenuSchema,
]);
export type ContextMenuEntry = z.infer<typeof ContextMenuEntrySchema>;

export const ContextMenuSchema = z.array(ContextMenuEntrySchema).min(1).max(60).readonly();
