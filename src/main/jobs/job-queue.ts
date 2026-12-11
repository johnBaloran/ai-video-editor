/**
 * Background job queue. Per-kind concurrency limits keep a 16GB Mac
 * responsive; every job is cancellable and reports progress.
 */
import { randomUUID } from 'node:crypto';

import type { AppError } from '../../shared/errors';
import { toAppError } from '../../shared/errors';
import type { JobKind, JobStatus, JobSummary } from '../../shared/jobs';
import type { Result } from '../../shared/result';

export interface JobContext {
  readonly signal: AbortSignal;
  progress(fraction: number | null): void;
}

export interface JobSpec {
  readonly kind: JobKind;
  readonly label: string;
  /** Jobs with the same key are deduplicated while queued or running. */
  readonly key?: string;
  run(context: JobContext): Promise<Result<unknown>>;
}

export type ConcurrencyLimits = Readonly<Record<JobKind, number>>;

export const DEFAULT_LIMITS: ConcurrencyLimits = {
  import: 1,
  thumbnail: 2,
  filmstrip: 1,
  waveform: 2,
  proxy: 1,
  analysis: 1,
  rhythm: 1,
  denoised: 1,
  mask: 1,
  shots: 1,
  describe: 1,
  model: 1,
  transcript: 1,
  export: 1,
};

const KEEP_FINISHED = 20;
const NOTIFY_INTERVAL_MS = 150;

interface Job {
  readonly id: string;
  readonly spec: JobSpec;
  status: JobStatus;
  progress: number | null;
  error: AppError | null;
  readonly controller: AbortController;
}

export class JobQueue {
  private readonly jobs: Job[] = [];
  private notifyTimer: NodeJS.Timeout | null = null;
  private idleWaiters: (() => void)[] = [];

  constructor(
    private readonly onChange: (jobs: readonly JobSummary[]) => void,
    private readonly limits: ConcurrencyLimits = DEFAULT_LIMITS,
  ) {}

  enqueue(spec: JobSpec): string {
    if (spec.key !== undefined) {
      const existing = this.jobs.find(
        (job) => job.spec.key === spec.key && (job.status === 'queued' || job.status === 'running'),
      );
      if (existing !== undefined) {
        return existing.id;
      }
    }
    const job: Job = {
      id: randomUUID(),
      spec,
      status: 'queued',
      progress: null,
      error: null,
      controller: new AbortController(),
    };
    this.jobs.push(job);
    this.pump();
    this.scheduleNotify();
    return job.id;
  }

  cancel(id: string): void {
    const job = this.jobs.find((candidate) => candidate.id === id);
    if (job === undefined) {
      return;
    }
    if (job.status === 'queued') {
      job.status = 'cancelled';
      this.scheduleNotify();
      this.checkIdle();
    } else if (job.status === 'running') {
      job.controller.abort();
    }
  }

  cancelAll(): void {
    for (const job of this.jobs) {
      this.cancel(job.id);
    }
  }

  list(): JobSummary[] {
    const active = this.jobs.filter((job) => job.status === 'queued' || job.status === 'running');
    const finished = this.jobs
      .filter((job) => job.status !== 'queued' && job.status !== 'running')
      .slice(-KEEP_FINISHED);
    return [...active, ...finished].map((job) => ({
      id: job.id,
      kind: job.spec.kind,
      label: job.spec.label,
      status: job.status,
      progress: job.progress,
      error: job.error?.message ?? null,
    }));
  }

  /** Resolves when nothing is queued or running (used by tests and shutdown). */
  whenIdle(): Promise<void> {
    if (this.isIdle()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  private isIdle(): boolean {
    return this.jobs.every((job) => job.status !== 'queued' && job.status !== 'running');
  }

  private checkIdle(): void {
    if (this.isIdle()) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const resolve of waiters) {
        resolve();
      }
    }
  }

  private runningCount(kind: JobKind): number {
    return this.jobs.filter((job) => job.spec.kind === kind && job.status === 'running').length;
  }

  private pump(): void {
    for (const job of this.jobs) {
      if (
        job.status === 'queued' &&
        this.runningCount(job.spec.kind) < this.limits[job.spec.kind]
      ) {
        job.status = 'running';
        void this.execute(job);
      }
    }
  }

  private async execute(job: Job): Promise<void> {
    const context: JobContext = {
      signal: job.controller.signal,
      progress: (fraction) => {
        job.progress = fraction === null ? null : Math.max(0, Math.min(1, fraction));
        this.scheduleNotify();
      },
    };
    try {
      const result = await job.spec.run(context);
      if (job.controller.signal.aborted) {
        job.status = 'cancelled';
      } else if (result.ok) {
        job.status = 'done';
        job.progress = 1;
      } else {
        job.status = result.error.code === 'CANCELLED' ? 'cancelled' : 'failed';
        job.error = result.error;
      }
    } catch (caught) {
      job.status = 'failed';
      job.error = toAppError(caught);
    }
    this.trimFinished();
    this.pump();
    this.scheduleNotify();
    this.checkIdle();
  }

  private trimFinished(): void {
    const finished = this.jobs.filter((job) => job.status !== 'queued' && job.status !== 'running');
    const excess = finished.length - KEEP_FINISHED;
    for (const job of finished.slice(0, Math.max(0, excess))) {
      this.jobs.splice(this.jobs.indexOf(job), 1);
    }
  }

  private scheduleNotify(): void {
    if (this.notifyTimer !== null) {
      return;
    }
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.onChange(this.list());
    }, NOTIFY_INTERVAL_MS);
    this.notifyTimer.unref();
  }
}
