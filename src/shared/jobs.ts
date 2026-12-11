import { z } from 'zod';

export const JOB_KINDS = [
  'import',
  'thumbnail',
  'filmstrip',
  'waveform',
  'proxy',
  'analysis',
  'rhythm',
  'denoised',
  'mask',
  'shots',
  'describe',
  'model',
  'transcript',
  'export',
] as const;
export const JobKindSchema = z.enum(JOB_KINDS);
export type JobKind = z.infer<typeof JobKindSchema>;

export const JOB_STATUSES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
export const JobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const JobSummarySchema = z
  .object({
    id: z.string(),
    kind: JobKindSchema,
    label: z.string(),
    status: JobStatusSchema,
    /** 0–1, or null when progress can't be measured. */
    progress: z.number().min(0).max(1).nullable(),
    error: z.string().nullable(),
  })
  .readonly();
export type JobSummary = z.infer<typeof JobSummarySchema>;

/** Import outcome shown to the user once an import job finishes. */
export const ImportReportSchema = z
  .object({
    imported: z.number().int().nonnegative(),
    duplicates: z.array(z.string()).readonly(),
    unsupported: z.array(z.string()).readonly(),
    failed: z.array(z.object({ path: z.string(), error: z.string() }).readonly()).readonly(),
  })
  .readonly();
export type ImportReport = z.infer<typeof ImportReportSchema>;
