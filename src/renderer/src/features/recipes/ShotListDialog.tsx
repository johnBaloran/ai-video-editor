import type { ReactElement } from 'react';

import type { MediaItem } from '../../../../shared/model/media';
import { cameraWords, shotList, shotListText } from '../../../../shared/model/recipe';
import type { Recipe } from '../../../../shared/model/recipe';
import { call, inform } from '../../state/store';

/** What to film for a recipe and the chosen music: one row per shot, copyable as text. */
export function ShotListDialog({
  recipe,
  music,
  onClose,
}: {
  readonly recipe: Recipe;
  readonly music: MediaItem | undefined;
  readonly onClose: () => void;
}): ReactElement {
  const list = shotList(
    recipe,
    music === undefined
      ? null
      : { bpm: music.tempo?.bpm ?? null, seconds: music.info.durationUs / 1_000_000 },
  );
  const text = shotListText(recipe.name, music?.fileName ?? null, list);
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Shot list"
        className="flex max-h-[80vh] w-[560px] flex-col rounded-lg border border-neutral-700 bg-neutral-900 shadow-2xl"
      >
        <div className="border-b border-neutral-800 p-3">
          <h2 className="text-sm font-semibold text-neutral-100">Shot list — {recipe.name}</h2>
          <p className="mt-1 text-xs text-neutral-400" data-testid="shot-list-summary">
            {list.shots.length} shots · {list.patternSeconds} s
            {list.plays > 1 ? ` · repeats ${String(list.plays)}× to fill the song` : ''}
            {music === undefined
              ? ' · no music chosen (reference lengths)'
              : ` · ${music.fileName}`}
          </p>
          <p className="mt-1 text-xs text-neutral-500">
            Film each shot for at least {list.filmAtLeastSeconds} s so you can pick the best moment.
            Camera hints come from how much each reference shot moves.
          </p>
        </div>
        <ol className="min-h-0 flex-1 overflow-auto p-3 text-xs">
          {list.shots.map((shot) => (
            <li
              key={shot.number}
              className="flex gap-3 border-b border-neutral-800 py-1.5 last:border-b-0"
              data-testid="shot-list-row"
            >
              <span className="w-5 text-right text-neutral-500">{shot.number}</span>
              <span className="w-24 font-mono text-neutral-200">
                {shot.seconds.toFixed(2)} s{shot.beats === null ? '' : ` · ${String(shot.beats)}b`}
              </span>
              <span className="w-44 text-neutral-400">{cameraWords(shot.camera)}</span>
              <span className="flex-1 text-neutral-200">{shot.note}</span>
            </li>
          ))}
        </ol>
        <div className="flex justify-end gap-2 border-t border-neutral-800 p-3 text-xs">
          <button
            type="button"
            className="rounded px-3 py-1 text-neutral-200 hover:bg-neutral-800"
            onClick={() => {
              void call('app:copyText', { text }).then((result) => {
                if (result.ok) {
                  inform('Shot list copied — paste it into Notes or a message.');
                }
              });
            }}
          >
            Copy as text
          </button>
          <button
            type="button"
            className="rounded bg-sky-600 px-3 py-1 text-white hover:bg-sky-500"
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
