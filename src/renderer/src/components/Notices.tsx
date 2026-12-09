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
          role="alert"
          className="pointer-events-auto flex items-start gap-3 rounded-md border border-red-900/60 bg-red-950/90 px-3 py-2 text-sm text-red-100 shadow-lg"
        >
          <p className="flex-1 select-text">{notice.message}</p>
          <button
            type="button"
            className="text-red-300 hover:text-white"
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
