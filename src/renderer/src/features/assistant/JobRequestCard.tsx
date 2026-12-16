import type { ReactElement } from 'react';

import type { PendingJob } from '../../../../shared/ai/job-request';
import { call } from '../../state/store';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800';

/** Something Claude Code asks to do (transcribe, analyse, …): the user allows or denies it. */
export function JobRequestCard({ job }: { readonly job: PendingJob }): ReactElement {
  const decide = (allow: boolean): void => {
    void call('assistant:decideJob', { id: job.id, allow });
  };
  return (
    <article
      aria-label={`Request: ${job.summary}`}
      className="mb-2 rounded border border-amber-700/70 bg-neutral-900 p-2"
    >
      <p className="text-[10px] tracking-wide text-amber-400 uppercase">Claude asks</p>
      <h3 className="text-sm font-semibold text-neutral-100">{job.summary}</h3>
      <p className="mt-0.5 text-neutral-400">{job.detail}</p>
      {job.why === '' ? null : <p className="mt-0.5 text-neutral-500">{job.why}</p>}
      <p className="mt-1 text-[10px] text-neutral-500">
        Runs on this Mac and only writes to the project — never to your footage.
      </p>
      <div className="mt-1.5 flex gap-1.5">
        <button
          type="button"
          className={`${button} border-emerald-700`}
          onClick={() => {
            decide(true);
          }}
        >
          Allow
        </button>
        <button
          type="button"
          className={button}
          onClick={() => {
            decide(false);
          }}
        >
          Deny
        </button>
      </div>
    </article>
  );
}
