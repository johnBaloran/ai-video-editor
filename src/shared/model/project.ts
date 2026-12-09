import { z } from 'zod';

import { RationalSchema } from '../time';

export const PROJECT_NAME_MAX_LENGTH = 200;

export const ProjectNameSchema = z
  .string()
  .trim()
  .min(1, 'Project name cannot be empty')
  .max(
    PROJECT_NAME_MAX_LENGTH,
    `Project name must be ${String(PROJECT_NAME_MAX_LENGTH)} characters or fewer`,
  );

export const ProjectSettingsSchema = z
  .object({
    frameRate: RationalSchema,
    width: z.number().int().positive().max(16_384),
    height: z.number().int().positive().max(16_384),
    sampleRate: z.literal(48_000),
  })
  .readonly();
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  frameRate: { num: 30, den: 1 },
  width: 1920,
  height: 1080,
  sampleRate: 48_000,
};

export const HistoryStateSchema = z
  .object({
    canUndo: z.boolean(),
    canRedo: z.boolean(),
    undoLabel: z.string().nullable(),
    redoLabel: z.string().nullable(),
  })
  .readonly();
export type HistoryState = z.infer<typeof HistoryStateSchema>;

/** Everything the renderer mirrors about the open project. Main process is the source of truth. */
export const ProjectSnapshotSchema = z
  .object({
    id: z.uuid(),
    path: z.string().min(1),
    name: ProjectNameSchema,
    schemaVersion: z.number().int().positive(),
    createdAt: z.iso.datetime(),
    settings: ProjectSettingsSchema,
    history: HistoryStateSchema,
  })
  .readonly();
export type ProjectSnapshot = z.infer<typeof ProjectSnapshotSchema>;

export const RecentProjectSchema = z
  .object({
    path: z.string().min(1),
    name: z.string(),
    lastOpenedAt: z.iso.datetime(),
    available: z.boolean(),
  })
  .readonly();
export type RecentProject = z.infer<typeof RecentProjectSchema>;
