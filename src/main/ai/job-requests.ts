/**
 * Jobs Claude Code asks for (transcribe, analyse, set language, vocabulary, descriptions): checked,
 * then run straight away or — by default — held until the user allows or denies them in the
 * Assistant panel. Claude waits a little for the answer, then can check back with the request id.
 */
import { randomUUID } from 'node:crypto';

import { JobRequestSchema } from '../../shared/ai/job-request';
import type { JobMode, JobRequest, PendingJob } from '../../shared/ai/job-request';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { LANGUAGE_LABELS } from '../../shared/transcription';

export interface JobRequestDeps {
  readonly mode: () => JobMode;
  /** The clips' names, or an error if any isn't in the open project. */
  readonly names: (mediaIds: readonly string[]) => Result<string[]>;
  /** Does the job; returns what happened, in a sentence. */
  readonly run: (request: JobRequest) => Promise<Result<string>>;
  readonly onChanged: (jobs: readonly PendingJob[]) => void;
}

/** How long Claude's call waits for the user before returning "still waiting". */
const WAIT_MS = 90_000;
/** Requests nobody answered are dropped after this. */
const EXPIRE_MS = 30 * 60_000;
const KEEP = 30;

export class JobRequestService {
  private jobs: PendingJob[] = [];
  private readonly requests = new Map<string, JobRequest>();
  private readonly waiters = new Map<string, (job: PendingJob) => void>();

  constructor(
    private readonly deps: JobRequestDeps,
    private readonly waitMs = WAIT_MS,
  ) {}

  list(): readonly PendingJob[] {
    this.expire();
    return this.jobs;
  }

  get(id: string): PendingJob | undefined {
    this.expire();
    return this.jobs.find((job) => job.id === id);
  }

  /** Checks a request, then runs it or waits (a while) for the user's answer. */
  async ask(input: unknown, why: string): Promise<Result<PendingJob>> {
    const parsed = JobRequestSchema.safeParse(input);
    if (!parsed.success) {
      return err(appError('VALIDATION', parsed.error.issues[0]?.message ?? 'Invalid request'));
    }
    const request = parsed.data;
    const described = this.describe(request);
    if (!described.ok) {
      return described;
    }
    const job: PendingJob = {
      id: randomUUID(),
      summary: described.value.summary,
      detail: described.value.detail,
      why: why.slice(0, 500),
      createdAt: new Date().toISOString(),
      status: 'waiting',
      outcome: null,
    };
    this.requests.set(job.id, request);
    this.jobs = [job, ...this.jobs].slice(0, KEEP);
    if (this.deps.mode() === 'run') {
      return ok(await this.settle(job.id, true));
    }
    this.changed();
    return ok(
      await new Promise<PendingJob>((resolve) => {
        const timer = setTimeout(() => {
          this.waiters.delete(job.id);
          resolve(this.get(job.id) ?? job);
        }, this.waitMs);
        this.waiters.set(job.id, (decided) => {
          clearTimeout(timer);
          resolve(decided);
        });
      }),
    );
  }

  /** The user's answer: allowed requests run now. */
  async decide(id: string, allow: boolean): Promise<Result<PendingJob>> {
    const job = this.get(id);
    if (job?.status !== 'waiting') {
      return err(appError('NOT_FOUND', 'That request is no longer waiting'));
    }
    return ok(await this.settle(id, allow));
  }

  private async settle(id: string, allow: boolean): Promise<PendingJob> {
    const request = this.requests.get(id);
    this.requests.delete(id);
    let status: PendingJob['status'] = 'denied';
    let outcome = 'The user said no.';
    if (allow && request !== undefined) {
      this.update(id, { status: 'allowed', outcome: 'Running…' });
      const ran = await this.deps.run(request);
      status = ran.ok ? 'allowed' : 'failed';
      outcome = ran.ok ? ran.value : ran.error.message;
    }
    const settled = this.update(id, { status, outcome });
    this.waiters.get(id)?.(settled);
    this.waiters.delete(id);
    return settled;
  }

  private update(id: string, change: Pick<PendingJob, 'status' | 'outcome'>): PendingJob {
    this.jobs = this.jobs.map((job) => (job.id === id ? { ...job, ...change } : job));
    this.changed();
    const job = this.jobs.find((candidate) => candidate.id === id);
    if (job === undefined) {
      throw new Error('request vanished'); // unreachable: ids are only removed past KEEP
    }
    return job;
  }

  private expire(): void {
    const now = Date.now();
    const stale = (job: PendingJob): boolean =>
      job.status === 'waiting' && now - Date.parse(job.createdAt) > EXPIRE_MS;
    if (!this.jobs.some(stale)) {
      return;
    }
    this.jobs = this.jobs.map((job) => {
      if (!stale(job)) {
        return job;
      }
      this.requests.delete(job.id);
      return { ...job, status: 'expired', outcome: 'Nobody answered in time.' };
    });
    this.changed();
  }

  private describe(request: JobRequest): Result<{ summary: string; detail: string }> {
    const clips = (ids: readonly string[]): Result<string> => {
      const names = this.deps.names(ids);
      return names.ok ? ok(names.value.join(', ')) : names;
    };
    const count = (n: number): string => `${String(n)} clip${n === 1 ? '' : 's'}`;
    switch (request.type) {
      case 'transcribe': {
        const detail = clips(request.mediaIds);
        const language =
          request.language === undefined ? '' : ` (${LANGUAGE_LABELS[request.language]})`;
        return detail.ok
          ? ok({
              summary: `Transcribe ${count(request.mediaIds.length)}${language} on this Mac`,
              detail: detail.value,
            })
          : detail;
      }
      case 'analyseShots': {
        const detail = clips(request.mediaIds);
        return detail.ok
          ? ok({
              summary: `Analyse the shots in ${count(request.mediaIds.length)} on this Mac`,
              detail: detail.value,
            })
          : detail;
      }
      case 'setLanguage': {
        const detail = clips(request.mediaIds);
        return detail.ok
          ? ok({
              summary: `Mark ${count(request.mediaIds.length)} as spoken in ${LANGUAGE_LABELS[request.language]}`,
              detail: detail.value,
            })
          : detail;
      }
      case 'addVocabulary':
        return ok({
          summary: 'Add words to the transcription vocabulary',
          detail: request.words.join(', '),
        });
      case 'saveDescriptions': {
        const detail = clips([request.mediaId]);
        const n = request.descriptions.length;
        return detail.ok
          ? ok({
              summary: `Save ${String(n)} description${n === 1 ? '' : 's'} of what Claude saw (searchable)`,
              detail: `${detail.value}: ${request.descriptions
                .slice(0, 3)
                .map((description) => `“${description.text}”`)
                .join(' ')}${n > 3 ? ' …' : ''}`,
            })
          : detail;
      }
    }
  }

  private changed(): void {
    this.deps.onChanged(this.jobs);
  }
}
