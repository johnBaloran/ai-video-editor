import type { ReactElement } from 'react';

import { dismissNotice, useAppState } from '../state/store';

export function Notices(): ReactElement | null {
  const notices = useAppState((state) => state.notices);
  if (notices.length === 0) {
    return null;
  }
  return (
    <div className="pointer-events-none fixed right-4 bottom-10 z-50 flex max-w-md flex-col gap-2">
      {notices.map((notice) => (
        <div
          key={notice.id}
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`pointer-events-auto flex items-start gap-3 rounded-md border px-3 py-2 text-sm shadow-lg ${notice.tone === 'error' ? 'border-red-900/60 bg-red-950/90 text-red-100' : 'border-neutral-700 bg-neutral-900/95 text-neutral-100'}`}
        >
          <p className="flex-1 select-text">{notice.message}</p>
          <button
            type="button"
            className="opacity-60 hover:opacity-100"
            aria-label="Dismiss"
            onClick={() => {
              dismissNotice(notice.id);
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
