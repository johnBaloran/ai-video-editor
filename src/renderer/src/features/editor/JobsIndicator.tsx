import { useState } from 'react';
import type { ReactElement } from 'react';

import { call, useAppState } from '../../state/store';

/** Status-bar summary of background work, with a list for progress and cancelling. */
export function JobsIndicator(): ReactElement | null {
  const jobs = useAppState((state) => state.jobs);
  const [open, setOpen] = useState(false);
  const active = jobs.filter((job) => job.status === 'running' || job.status === 'queued');
  const failed = jobs.filter((job) => job.status === 'failed');

  if (jobs.length === 0) {
    return null;
  }
  const running = active.find((job) => job.status === 'running');
  const summary =
    active.length === 0
      ? failed.length > 0
        ? `${String(failed.length)} task(s) failed`
        : 'Background tasks done'
      : `${running?.label ?? 'Waiting'}${running?.progress === null || running?.progress === undefined ? '' : ` ${String(Math.round(running.progress * 100))}%`}${active.length > 1 ? ` · ${String(active.length - 1)} more` : ''}`;

  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        data-testid="jobs-indicator"
        className={`max-w-96 truncate ${failed.length > 0 && active.length === 0 ? 'text-amber-400' : 'text-neutral-400'} hover:text-neutral-200`}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {active.length > 0 ? '⟳ ' : ''}
        {summary}
      </button>
      {open ? (
        <div className="absolute bottom-6 left-0 z-40 max-h-80 w-96 overflow-auto rounded-md border border-neutral-700 bg-neutral-900 p-2 shadow-xl">
          <ul className="flex flex-col gap-1.5">
            {jobs.map((job) => (
              <li key={job.id} className="text-xs">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-neutral-300" title={job.label}>
                    {job.label}
                  </span>
                  <span className="shrink-0 text-neutral-500">
                    {job.status === 'running' && job.progress !== null
                      ? `${String(Math.round(job.progress * 100))}%`
                      : job.status}
                  </span>
                  {job.status === 'running' || job.status === 'queued' ? (
                    <button
                      type="button"
                      aria-label={`Cancel ${job.label}`}
                      className="shrink-0 text-neutral-500 hover:text-red-300"
                      onClick={() => void call('jobs:cancel', { jobId: job.id })}
                    >
                      ✕
                    </button>
                  ) : null}
                </div>
                {job.status === 'running' && job.progress !== null ? (
                  <div className="mt-0.5 h-1 rounded bg-neutral-800">
                    <div
                      className="h-1 rounded bg-sky-500"
                      style={{ width: `${String(job.progress * 100)}%` }}
                    />
                  </div>
                ) : null}
                {job.error === null ? null : <p className="mt-0.5 text-red-300">{job.error}</p>}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
