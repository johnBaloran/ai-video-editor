import { useState } from 'react';
import type { ReactElement } from 'react';

import { footageRate, footageSize, supportedRate } from '../../../../shared/footage-rate';
import { outputSize } from '../../../../shared/model/recipe';
import type { SequenceTimeline } from '../../../../shared/model/timeline';
import { FRAME_RATES } from '../../../../shared/time';
import { applyEdit } from '../../state/actions';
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
  const media = useAppState((state) => state.library.media);
  const footage = footageRate(media);
  const shot = footageSize(media);
  const activeLabel = supportedRate(active.sequence.frameRate.num / active.sequence.frameRate.den);
  const mismatch = footage !== null && footage.share >= 0.5 && activeLabel !== footage.label;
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
      {mismatch ? (
        <button
          type="button"
          data-testid="rate-mismatch"
          className="h-6 rounded border border-amber-700 px-1.5 text-xs text-amber-300 hover:bg-amber-950 disabled:opacity-70"
          disabled={active.clips.length > 0}
          title={
            active.clips.length > 0
              ? `This sequence is ${activeLabel ?? 'another rate'} fps but most of your footage is ${footage.label} — clips will drop or repeat frames. Its rate can’t change once clips are on it: make a new sequence at ${footage.label}.`
              : `Most of your footage is ${footage.label} fps. Click to match it.`
          }
          onClick={() => {
            void applyEdit({
              type: 'sequence.update',
              sequenceId: active.sequence.id,
              frameRate: FRAME_RATES[footage.label],
            });
          }}
        >
          ⚠ {activeLabel ?? '?'} fps · footage {footage.label}
          {active.clips.length > 0 ? '' : ' — Match'}
        </button>
      ) : null}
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
            frameRate:
              footage === null
                ? (projectRate ?? active.sequence.frameRate)
                : FRAME_RATES[footage.label],
            // The footage's shape (capped at HD), so a landscape reel starts landscape.
            size:
              shot === null ? { width: 1920, height: 1080 } : outputSize(shot.width, shot.height),
          }}
          footageLabel={footage?.label ?? null}
          fallbackId={fallback?.sequence.id}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
    </>
  );
}
