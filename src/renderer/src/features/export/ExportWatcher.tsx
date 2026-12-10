import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import { call, inform, useAppState } from '../../state/store';

/** Announces the latest finished export with "Show in Finder", and failed exports. */
export function ExportWatcher(): ReactElement | null {
  const jobs = useAppState((state) => state.jobs);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const reported = useRef(new Set<string>());
  useEffect(() => {
    for (const job of jobs) {
      if (job.kind === 'export' && job.status === 'failed' && !reported.current.has(job.id)) {
        reported.current.add(job.id);
        inform(`Export failed: ${job.error ?? 'unknown error'}`);
      }
    }
  }, [jobs]);
  const latest = jobs.filter((job) => job.kind === 'export' && job.status === 'done').at(-1);
  if (latest === undefined || latest.id === dismissed) {
    return null;
  }
  return (
    <div
      role="status"
      data-testid="export-finished"
      className="fixed right-4 bottom-20 z-40 flex items-center gap-3 rounded border border-emerald-700 bg-neutral-900 px-3 py-2 text-xs text-neutral-200 shadow-lg"
    >
      Export finished.
      <button
        type="button"
        className="text-sky-400 hover:underline"
        onClick={() => {
          void call('export:revealLast', {});
        }}
      >
        Show in Finder
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        className="text-neutral-500 hover:text-white"
        onClick={() => {
          setDismissed(latest.id);
        }}
      >
        ×
      </button>
    </div>
  );
}
