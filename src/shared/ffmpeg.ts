import { z } from 'zod';

export const BinaryStatusSchema = z.discriminatedUnion('found', [
  z.object({ found: z.literal(true), path: z.string(), version: z.string() }).readonly(),
  z.object({ found: z.literal(false), searched: z.array(z.string()).readonly() }).readonly(),
]);
export type BinaryStatus = z.infer<typeof BinaryStatusSchema>;

export const FfmpegStatusSchema = z
  .object({
    ffmpeg: BinaryStatusSchema,
    ffprobe: BinaryStatusSchema,
    configuredDir: z.string().nullable(),
  })
  .readonly();
export type FfmpegStatus = z.infer<typeof FfmpegStatusSchema>;
