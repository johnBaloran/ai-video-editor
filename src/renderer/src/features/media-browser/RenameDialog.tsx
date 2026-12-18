import { useState } from 'react';
import type { ReactElement } from 'react';

import { DisplayNameSchema, mediaName } from '../../../../shared/model/media';
import type { MediaItem } from '../../../../shared/model/media';
import { applyEdit } from '../../state/actions';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

/** Names an item in the app; the file on disk keeps its name. Undoable. */
export function RenameDialog({
  item,
  onClose,
}: {
  readonly item: MediaItem;
  readonly onClose: () => void;
}): ReactElement {
  const [draft, setDraft] = useState(mediaName(item));
  const parsed = DisplayNameSchema.safeParse(draft);
  const save = (name: string | null): void => {
    onClose();
    if (name !== item.displayName) {
      void applyEdit({ type: 'media.rename', mediaId: item.id, name });
    }
  };
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onClose();
        }
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Rename"
        className="w-80 rounded-lg border border-neutral-700 bg-neutral-900 p-4 text-xs shadow-xl"
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed.success) {
            save(parsed.data === item.fileName ? null : parsed.data);
          }
        }}
      >
        <label className="block text-neutral-400">
          Name
          <input
            aria-label="Name"
            autoFocus
            className="mt-1 block w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-neutral-100 outline-none focus:border-sky-600"
            value={draft}
            onFocus={(event) => {
              event.currentTarget.select();
            }}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
          />
        </label>
        <p className="mt-1 text-neutral-500">
          Only the app uses this name. The file stays {item.fileName}.
        </p>
        <div className="mt-3 flex justify-end gap-2">
          {item.displayName === null ? null : (
            <button
              type="button"
              className={button}
              onClick={() => {
                save(null);
              }}
            >
              Use file name
            </button>
          )}
          <button type="button" className={button} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={button} disabled={!parsed.success}>
            Rename
          </button>
        </div>
      </form>
    </div>
  );
}
