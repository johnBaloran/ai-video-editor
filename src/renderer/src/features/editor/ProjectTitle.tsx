import { useState } from 'react';
import type { ReactElement } from 'react';

import { PROJECT_NAME_MAX_LENGTH } from '../../../../shared/model/project';
import { renameProject } from '../../state/actions';

export function ProjectTitle({ name }: { readonly name: string }): ReactElement {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = async (): Promise<void> => {
    if (draft === null) {
      return;
    }
    const next = draft.trim();
    setDraft(null);
    if (next.length > 0 && next !== name) {
      await renameProject(next);
    }
  };

  if (draft === null) {
    return (
      <button
        type="button"
        title="Rename project"
        className="truncate rounded px-1.5 py-0.5 text-sm font-medium hover:bg-neutral-800"
        onClick={() => {
          setDraft(name);
        }}
      >
        {name}
      </button>
    );
  }

  return (
    <input
      aria-label="Project name"
      // Focus on open: the user just clicked the title to rename it.
      autoFocus
      maxLength={PROJECT_NAME_MAX_LENGTH}
      value={draft}
      className="w-64 rounded border border-sky-600 bg-neutral-900 px-1.5 py-0.5 text-sm outline-none"
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          void commit();
        } else if (event.key === 'Escape') {
          setDraft(null);
        }
      }}
    />
  );
}
