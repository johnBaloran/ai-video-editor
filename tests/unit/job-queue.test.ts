import { describe, expect, it } from 'vitest';

import { JobQueue } from '../../src/main/jobs/job-queue';
import type { JobContext, ConcurrencyLimits } from '../../src/main/jobs/job-queue';
import { appError } from '../../src/shared/errors';
import { err, ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';

const LIMITS: ConcurrencyLimits = {
  import: 1,
  thumbnail: 2,
  filmstrip: 1,
  waveform: 1,
  proxy: 1,
  analysis: 1,
  rhythm: 1,
  denoised: 1,
  mask: 1,
  shots: 1,
  describe: 1,
  model: 1,
  transcribe: 1,
  export: 1,
};

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A job that waits until released (or aborted). */
function gatedJob(gate: Promise<void>, onStart?: () => void) {
  return async (context: JobContext): Promise<Result<void>> => {
    onStart?.();
    await Promise.race([
      gate,
      new Promise<void>((resolve) => {
        context.signal.addEventListener('abort', () => {
          resolve();
        });
      }),
    ]);
    return context.signal.aborted ? err(appError('CANCELLED', 'cancelled')) : ok(undefined);
  };
}

describe('JobQueue', () => {
  it('respects per-kind concurrency', async () => {
    const queue = new JobQueue(() => undefined, LIMITS);
    const gate = deferred();
    let started = 0;
    for (let index = 0; index < 5; index++) {
      queue.enqueue({
        kind: 'thumbnail',
        label: `t${String(index)}`,
        run: gatedJob(gate.promise, () => {
          started += 1;
        }),
      });
    }
    queue.enqueue({ kind: 'proxy', label: 'p', run: gatedJob(gate.promise) });
    await Promise.resolve();
    // thumbnail limit is 2; the proxy runs alongside because limits are per kind
    expect(started).toBe(2);
    expect(queue.list().filter((job) => job.status === 'running')).toHaveLength(3);
    gate.resolve();
    await queue.whenIdle();
    expect(started).toBe(5);
    expect(queue.list().every((job) => job.status === 'done')).toBe(true);
  });

  it('cancels queued and running jobs', async () => {
    const queue = new JobQueue(() => undefined, LIMITS);
    const gate = deferred();
    const running = queue.enqueue({ kind: 'proxy', label: 'a', run: gatedJob(gate.promise) });
    const queued = queue.enqueue({ kind: 'proxy', label: 'b', run: gatedJob(gate.promise) });
    queue.cancel(queued);
    queue.cancel(running);
    await queue.whenIdle();
    const statuses = Object.fromEntries(queue.list().map((job) => [job.label, job.status]));
    expect(statuses).toEqual({ a: 'cancelled', b: 'cancelled' });
  });

  it('deduplicates by key while active', async () => {
    const queue = new JobQueue(() => undefined, LIMITS);
    const gate = deferred();
    const first = queue.enqueue({
      kind: 'waveform',
      label: 'w',
      key: 'k',
      run: gatedJob(gate.promise),
    });
    const second = queue.enqueue({
      kind: 'waveform',
      label: 'w',
      key: 'k',
      run: gatedJob(gate.promise),
    });
    expect(second).toBe(first);
    gate.resolve();
    await queue.whenIdle();
  });

  it('records failures and thrown errors without crashing', async () => {
    const queue = new JobQueue(() => undefined, LIMITS);
    queue.enqueue({
      kind: 'import',
      label: 'bad',
      run: () => Promise.resolve(err(appError('IO', 'disk full'))),
    });
    queue.enqueue({
      kind: 'filmstrip',
      label: 'throws',
      run: () => Promise.reject(new Error('boom')),
    });
    await queue.whenIdle();
    const byLabel = Object.fromEntries(queue.list().map((job) => [job.label, job]));
    expect(byLabel['bad']).toMatchObject({ status: 'failed', error: 'disk full' });
    expect(byLabel['throws']).toMatchObject({ status: 'failed', error: 'boom' });
  });

  it('notifies listeners (throttled) with summaries', async () => {
    const seen: number[] = [];
    const queue = new JobQueue((jobs) => seen.push(jobs.length), LIMITS);
    queue.enqueue({ kind: 'import', label: 'x', run: () => Promise.resolve(ok(undefined)) });
    await queue.whenIdle();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.length).toBeGreaterThan(0);
  });
});
