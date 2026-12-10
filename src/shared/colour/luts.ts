import { z } from 'zod';

/** An imported LUT as listed in the project. */
export const LutInfoSchema = z
  .object({ id: z.uuid(), name: z.string().min(1).max(80), size: z.number().int().min(2).max(65) })
  .readonly();
export type LutInfo = z.infer<typeof LutInfoSchema>;
