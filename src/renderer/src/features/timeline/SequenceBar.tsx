import { useState } from 'react';
import type { ReactElement } from 'react';

import type { SequenceTimeline } from '../../../../shared/model/timeline';
import {
  setActiveSequence,
  setRecipeDialog,
  useAppState,
  setExportOpen,
  getState,
} from '../../state/store';
import { addTextAtPlayhead, importCaptions } from './text-actions';
import { SequenceDialog } from './SequenceDialog';

/** Picks the sequence shown in the timeline; creates sequences and edits their settings. */
export function SequenceBar({ active }: { readonly active: SequenceTimeline }): ReactElement {
  const sequences = useAppState((state) => state.timeline.sequences);
  const projectRate = useAppState((state) => state.project?.settings.frameRate);
  const [dialog, setDialog] = useState<'new' | 'edit' | null>(null);
  const fallback = sequences.find((s) => s.sequence.id !== active.sequence.id);

  return (
    <>
      <select
        aria-label="Sequence"
        className="h-6 max-w-40 rounded border border-neutral-700 bg-neutral-950 px-1 text-xs text-neutral-200"
        value={active.sequence.id}
        onChange={(event) => {
          setActiveSequence(event.target.value);
        }}
      >
        {sequences.map((s) => (
          <option key={s.sequence.id} value={s.sequence.id}>
            {s.sequence.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        aria-label="Sequence settings"
        title="Sequence settings"
        className="h-6 rounded px-1.5 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
        onClick={() => {
          setDialog('edit');
        }}
      >
        ⚙
      </button>
      <button
        type="button"
        aria-label="New sequence"
        title="New sequence"
        className="h-6 rounded px-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
        onClick={() => {
          setDialog('new');
        }}
      >
        + Sequence
      </button>
      <button
        type="button"
        title="Recipes: a reference's structure, ready to fill"
        className="h-6 rounded px-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
        onClick={() => {
          setRecipeDialog({ kind: 'library' });
        }}
      >
        Recipes
      </button>
      <button
        type="button"
        title="Export this sequence to a video file (⌘E)"
        disabled={active.clips.length === 0}
        className="h-6 rounded px-1.5 text-xs text-neutral-300 hover:bg-neutral-800 disabled:opacity-40"
        onClick={() => {
          setExportOpen(true);
        }}
      >
        Export…
      </button>
      <button
        type="button"
        title="Add a title at the playhead"
        className="h-6 rounded px-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
        onClick={() => {
          addTextAtPlayhead(active, getState().timelineView.playhead);
        }}
      >
        + Text
      </button>
      <button
        type="button"
        title="Import captions from an .srt file"
        className="h-6 rounded px-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
        onClick={() => {
          void importCaptions(active);
        }}
      >
        Captions…
      </button>
      <span className="mx-1 h-4 w-px bg-neutral-700" />
      {dialog === null ? null : (
        <SequenceDialog
          editing={dialog === 'edit' ? active : undefined}
          sequenceCount={sequences.length}
          defaults={{
            name: `Sequence ${String(sequences.length + 1)}`,
            frameRate: projectRate ?? active.sequence.frameRate,
          }}
          fallbackId={fallback?.sequence.id}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
    </>
  );
}
