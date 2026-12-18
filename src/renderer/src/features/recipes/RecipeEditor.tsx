import { useState } from 'react';
import type { ReactElement } from 'react';

import {
  CAMERA_HINTS,
  RECIPE_SHAPES,
  RecipeSchema,
  slotSeconds,
} from '../../../../shared/model/recipe';
import type { Recipe, RecipeSlot, StoredRecipe } from '../../../../shared/model/recipe';
import { applyEdit } from '../../state/actions';
import { ShotListDialog } from './ShotListDialog';
import {
  call,
  inform,
  setActiveSequence,
  setRecipeDialog,
  setViewerMode,
  useAppState,
} from '../../state/store';
import { mediaName } from '../../../../shared/model/media';

const field =
  'rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-xs text-neutral-100';

function colourOf(slot: RecipeSlot): string {
  const c = slot.colour;
  return c === null
    ? 'transparent'
    : `rgb(${String(Math.round(c.r * 255))} ${String(Math.round(c.g * 255))} ${String(Math.round(c.b * 255))})`;
}

/**
 * Edits one recipe: the slots a generated sequence will have. Changes stay in a draft until
 * Save, which is one undoable edit.
 */
export function RecipeEditor({ stored }: { readonly stored: StoredRecipe }): ReactElement {
  const [draft, setDraft] = useState<Recipe>(stored.recipe);
  const media = useAppState((state) => state.library.media);
  // Music candidates: your own media with sound, sound-only files first.
  const music = media
    .filter((item) => item.role === 'footage' && item.info.audio !== null)
    .sort((a, b) =>
      a.kind === b.kind ? a.fileName.localeCompare(b.fileName) : a.kind === 'audio' ? -1 : 1,
    );
  const [musicId, setMusicId] = useState<string>(music[0]?.id ?? '');
  const [showShotList, setShowShotList] = useState(false);
  const valid = RecipeSchema.safeParse(draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(stored.recipe);
  const bpm = draft.sourceBpm;
  const totalBeats = draft.slots.reduce((sum, slot) => sum + (slot.beats ?? 0), 0);
  const totalSeconds = draft.slots.reduce((sum, slot) => sum + slotSeconds(slot, bpm), 0);

  const setSlot = (index: number, change: Partial<RecipeSlot>): void => {
    setDraft({
      ...draft,
      slots: draft.slots.map((slot, i) => (i === index ? { ...slot, ...change } : slot)),
    });
  };
  const move = (index: number, by: -1 | 1): void => {
    const slots = [...draft.slots];
    const [slot] = slots.splice(index, 1);
    if (slot !== undefined) {
      slots.splice(index + by, 0, slot);
      setDraft({ ...draft, slots });
    }
  };
  const close = (): void => {
    setRecipeDialog(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Recipe"
        className="flex max-h-[85vh] w-[720px] flex-col rounded-lg border border-neutral-700 bg-neutral-900 shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-neutral-800 p-3">
          <input
            aria-label="Recipe name"
            className={`${field} flex-1 text-sm`}
            value={draft.name}
            onChange={(event) => {
              setDraft({ ...draft, name: event.target.value });
            }}
          />
          <div
            role="radiogroup"
            aria-label="Match strength"
            className="flex overflow-hidden rounded border border-neutral-700 text-xs"
            title="Close keeps the reference's slot pattern. Loose keeps its feel but fits your music: whole beats, cuts on bar lines, repeated to the end of the song."
          >
            {(['close', 'loose'] as const).map((match) => (
              <button
                key={match}
                type="button"
                role="radio"
                aria-checked={draft.match === match}
                className={`px-2 py-0.5 ${draft.match === match ? 'bg-sky-700 text-white' : 'text-neutral-300 hover:bg-neutral-800'}`}
                onClick={() => {
                  setDraft({ ...draft, match });
                }}
              >
                {match === 'close' ? 'Close' : 'Loose'}
              </button>
            ))}
          </div>
          <div
            role="radiogroup"
            aria-label="Shape"
            className="flex overflow-hidden rounded border border-neutral-700 text-xs"
            title="Sequences made from this recipe: your footage's shape (a landscape reel stays landscape), or the reference's."
          >
            {RECIPE_SHAPES.map((shape) => (
              <button
                key={shape}
                type="button"
                role="radio"
                aria-checked={draft.shape === shape}
                className={`px-2 py-0.5 ${draft.shape === shape ? 'bg-sky-700 text-white' : 'text-neutral-300 hover:bg-neutral-800'}`}
                onClick={() => {
                  setDraft({ ...draft, shape });
                }}
              >
                {shape === 'footage'
                  ? 'Footage shape'
                  : `Reference ${String(draft.width)}×${String(draft.height)}`}
              </button>
            ))}
          </div>
          {bpm === null ? null : (
            <span className="text-xs text-neutral-500">reference {bpm.toFixed(1)} BPM</span>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          <table className="w-full text-xs">
            <thead className="text-left text-neutral-500">
              <tr>
                <th className="w-8 pb-1">#</th>
                <th className="w-24 pb-1">Beats</th>
                <th className="w-20 pb-1">Seconds</th>
                <th className="w-24 pb-1">Camera</th>
                <th className="pb-1">Note (what goes here)</th>
                <th className="w-28 pb-1" />
              </tr>
            </thead>
            <tbody>
              {draft.slots.map((slot, index) => (
                <tr key={index} className="border-t border-neutral-800" data-testid="recipe-slot">
                  <td className="py-1">
                    <span className="flex items-center gap-1.5">
                      <span
                        className="inline-block h-3 w-3 rounded-sm border border-neutral-700"
                        style={{ backgroundColor: colourOf(slot) }}
                        title="The reference shot's average colour"
                      />
                      {index + 1}
                    </span>
                  </td>
                  <td>
                    <input
                      type="number"
                      aria-label={`Slot ${String(index + 1)} beats`}
                      step={0.5}
                      min={0.5}
                      className={`${field} w-20`}
                      value={slot.beats ?? ''}
                      placeholder="—"
                      onChange={(event) => {
                        const value = event.target.value === '' ? null : Number(event.target.value);
                        setSlot(index, { beats: value });
                      }}
                    />
                  </td>
                  <td className="font-mono text-neutral-400">
                    {slotSeconds(slot, bpm).toFixed(2)}
                  </td>
                  <td>
                    <select
                      aria-label={`Slot ${String(index + 1)} camera`}
                      title="From how much the reference shot moves; change it if you know better"
                      className={`${field} w-24`}
                      value={slot.camera ?? ''}
                      onChange={(event) => {
                        const camera = CAMERA_HINTS.find((hint) => hint === event.target.value);
                        setSlot(index, { camera: camera ?? null });
                      }}
                    >
                      <option value="">—</option>
                      <option value="steady">Steady</option>
                      <option value="slow">Slow move</option>
                      <option value="fast">Fast move</option>
                    </select>
                  </td>
                  <td>
                    <input
                      aria-label={`Slot ${String(index + 1)} note`}
                      className={`${field} w-full`}
                      value={slot.note}
                      placeholder="e.g. wide shot, on the drop"
                      onChange={(event) => {
                        setSlot(index, { note: event.target.value });
                      }}
                    />
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <button
                      type="button"
                      aria-label={`Move slot ${String(index + 1)} up`}
                      disabled={index === 0}
                      className="px-1 text-neutral-400 hover:text-white disabled:opacity-30"
                      onClick={() => {
                        move(index, -1);
                      }}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`Move slot ${String(index + 1)} down`}
                      disabled={index === draft.slots.length - 1}
                      className="px-1 text-neutral-400 hover:text-white disabled:opacity-30"
                      onClick={() => {
                        move(index, 1);
                      }}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Duplicate slot ${String(index + 1)}`}
                      className="px-1 text-neutral-400 hover:text-white"
                      onClick={() => {
                        const slots = [...draft.slots];
                        slots.splice(index + 1, 0, slot);
                        setDraft({ ...draft, slots });
                      }}
                    >
                      ⧉
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove slot ${String(index + 1)}`}
                      disabled={draft.slots.length <= 1}
                      className="px-1 text-neutral-400 hover:text-red-300 disabled:opacity-30"
                      onClick={() => {
                        setDraft({ ...draft, slots: draft.slots.filter((_, i) => i !== index) });
                      }}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            type="button"
            className="mt-2 rounded px-2 py-1 text-xs text-sky-300 hover:bg-neutral-800"
            onClick={() => {
              setDraft({
                ...draft,
                slots: [
                  ...draft.slots,
                  {
                    beats: bpm === null ? null : 2,
                    seconds: 1,
                    transition: 'cut',
                    note: '',
                    camera: null,
                    colour: null,
                  },
                ],
              });
            }}
          >
            + Add slot
          </button>
        </div>

        <div className="flex items-center gap-2 border-t border-neutral-800 px-3 pt-3 text-xs">
          <label className="flex items-center gap-1.5 text-neutral-400">
            Music
            <select
              aria-label="Music"
              className={`${field} max-w-64`}
              value={musicId}
              onChange={(event) => {
                setMusicId(event.target.value);
              }}
            >
              {music.map((item) => (
                <option key={item.id} value={item.id}>
                  {mediaName(item)}
                  {item.tempo === null
                    ? ''
                    : item.tempo.bpm === null
                      ? ' (no steady beat)'
                      : ` (${item.tempo.bpm.toFixed(0)} BPM)`}
                </option>
              ))}
              <option value="">No music (slots in seconds)</option>
            </select>
          </label>
          <button
            type="button"
            disabled={changed}
            title={
              changed ? 'Save the recipe first' : 'Make a new sequence with these slots on the beat'
            }
            className="rounded bg-emerald-700 px-3 py-1 text-white hover:bg-emerald-600 disabled:opacity-40"
            onClick={() => {
              void call('recipes:generate', {
                recipeId: stored.id,
                musicMediaId: musicId === '' ? null : musicId,
              }).then((result) => {
                if (result.ok) {
                  setActiveSequence(result.value.sequenceId);
                  setViewerMode('timeline');
                  close();
                  inform('Generated a sequence: fill each marked slot with a clip.');
                }
              });
            }}
          >
            Generate sequence
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 text-neutral-200 hover:bg-neutral-800"
            title="What to film for this recipe and music"
            onClick={() => {
              setShowShotList(true);
            }}
          >
            Shot list
          </button>
          {music.length > 0 && music.every((item) => item.tempo === null) ? (
            <span className="text-neutral-500">Beats are still being measured…</span>
          ) : null}
        </div>
        <div className="flex items-center gap-2 border-t border-neutral-800 p-3 text-xs">
          <span className="text-neutral-400" data-testid="recipe-totals">
            {draft.slots.length} slots
            {totalBeats > 0 ? ` · ${String(totalBeats)} beats` : ''} · {totalSeconds.toFixed(1)} s
          </span>
          {valid.success ? null : (
            <span className="text-red-300">
              {valid.error.issues[0]?.message ?? 'Check the slots'}
            </span>
          )}
          <span className="flex-1" />
          <button
            type="button"
            className="rounded px-2 py-1 text-red-300 hover:bg-red-950"
            onClick={() => {
              void applyEdit({ type: 'recipe.delete', recipeId: stored.id }).then((done) => {
                if (done) {
                  close();
                }
              });
            }}
          >
            Delete
          </button>
          <button
            type="button"
            disabled={!valid.success}
            className="rounded px-2 py-1 text-neutral-200 hover:bg-neutral-800 disabled:opacity-40"
            onClick={() => {
              if (valid.success) {
                void call('templates:save', { recipe: valid.data }).then((result) => {
                  if (result.ok) {
                    inform(`Saved "${valid.data.name}" as a template for every project.`);
                  }
                });
              }
            }}
          >
            Save as template
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 text-neutral-300 hover:bg-neutral-800"
            onClick={close}
          >
            Close
          </button>
          <button
            type="button"
            disabled={!valid.success || !changed}
            className="rounded bg-sky-600 px-3 py-1 text-white hover:bg-sky-500 disabled:opacity-40"
            onClick={() => {
              if (valid.success) {
                void applyEdit({ type: 'recipe.update', recipeId: stored.id, recipe: valid.data });
              }
            }}
          >
            Save
          </button>
        </div>
      </div>
      {showShotList ? (
        <ShotListDialog
          recipe={draft}
          music={music.find((item) => item.id === musicId)}
          onClose={() => {
            setShowShotList(false);
          }}
        />
      ) : null}
    </div>
  );
}
