import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { FootageAnalysisSchema, shotTags } from '../../../../shared/analysis/shots';
import type { FootageAnalysis } from '../../../../shared/analysis/shots';
import {
  SHEET_PADDING,
  SHEET_TILE_WIDTH,
  sheetColumns,
  sheetPicks,
  sheetTileHeight,
} from '../../../../shared/analysis/sheet';
import { toFrames } from '../../../../shared/brand';
import { mediaUrl } from '../../../../shared/media-urls';
import { displaySize } from '../../../../shared/model/media';
import type { MediaItem } from '../../../../shared/model/media';
import { formatTimecode } from '../../../../shared/time';
import { call, showInSource, useAppState } from '../../state/store';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';
const THUMB_WIDTH = 96;

/** A clip's shots: key frames, what the camera does, and points worth cutting on. */
export function ShotsSection({ item }: { readonly item: MediaItem }): ReactElement | null {
  const derived = item.derived.shots;
  const job = useAppState((state) =>
    state.jobs.find(
      (candidate) =>
        candidate.kind === 'shots' &&
        (candidate.status === 'running' || candidate.status === 'queued') &&
        candidate.label.endsWith(item.fileName),
    ),
  );
  const [analysis, setAnalysis] = useState<{ version: string; value: FootageAnalysis } | null>(
    null,
  );
  const version = derived?.status === 'ready' ? derived.version : null;
  useEffect(() => {
    if (version === null) {
      return undefined;
    }
    let live = true;
    void fetch(mediaUrl('shots', item.id, version))
      .then((response) => response.json())
      .then((json: unknown) => {
        const parsed = FootageAnalysisSchema.safeParse(json);
        if (live && parsed.success) {
          setAnalysis({ version, value: parsed.data });
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [item.id, version]);

  const video = item.info.video;
  if (video === null || item.info.durationUs === 0) {
    return null;
  }
  const rate = video.frameRate;
  const busy = job !== undefined || derived?.status === 'pending';
  const analyse = (): void => {
    void call('media:analyseShots', { mediaIds: [item.id] });
  };
  const current = analysis !== null && analysis.version === version ? analysis.value : null;
  const tc = (frame: number): string => formatTimecode(toFrames(frame), rate);

  // Cutting the key-frame sheet back into tiles (same layout as the sheet was made with).
  const size = displaySize(video);
  const picks = current === null ? [] : sheetPicks(current.shots.length);
  const columns = sheetColumns(picks.length);
  const tileHeight = sheetTileHeight(size.width, size.height);
  const scale = THUMB_WIDTH / SHEET_TILE_WIDTH;
  const sheetWidth = columns * SHEET_TILE_WIDTH + (columns - 1) * SHEET_PADDING;
  const thumb = (shotIndex: number): ReactElement | null => {
    const tile = picks.indexOf(shotIndex);
    if (tile === -1 || version === null) {
      return null;
    }
    const column = tile % columns;
    const row = Math.floor(tile / columns);
    return (
      <span
        aria-hidden="true"
        className="block shrink-0 rounded-sm bg-neutral-800"
        style={{
          width: THUMB_WIDTH,
          height: Math.round(tileHeight * scale),
          backgroundImage: `url("${mediaUrl('shotsheet', item.id, version)}")`,
          backgroundSize: `${String(sheetWidth * scale)}px auto`,
          backgroundPosition: `${String(-column * (SHEET_TILE_WIDTH + SHEET_PADDING) * scale)}px ${String(-row * (tileHeight + SHEET_PADDING) * scale)}px`,
        }}
      />
    );
  };

  return (
    <section className="border-t border-neutral-800 px-3 py-2" aria-label="Shots">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
          Shots
        </h3>
        <button type="button" className={button} disabled={busy} onClick={analyse}>
          {derived?.status === 'ready' ? 'Analyse again' : 'Analyse shots'}
        </button>
      </div>
      {busy ? (
        <p className="text-xs text-neutral-500" role="status">
          Analysing shots…{' '}
          {job?.progress === null || job === undefined
            ? ''
            : `${String(Math.round(job.progress * 100))}%`}
        </p>
      ) : derived?.status === 'failed' ? (
        <p className="text-xs text-amber-400">
          Couldn’t analyse it: {derived.error ?? 'unknown error'}
        </p>
      ) : current === null ? (
        <p className="text-xs text-neutral-500">
          Finds the shots in this clip, how steady, bright and sharp each is, which way the camera
          moves, and hidden cut points — all on this Mac.
        </p>
      ) : (
        <>
          <ul className="space-y-1" aria-label="Shot list">
            {current.shots.map((shot, index) => (
              <li key={shot.from}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded p-1 text-left hover:bg-neutral-800"
                  title="Show this shot in the Source viewer"
                  onClick={() => {
                    showInSource(item.id, shot.keyFrame);
                  }}
                >
                  {thumb(index)}
                  <span className="min-w-0 text-xs">
                    <span className="block font-mono text-neutral-300">
                      {tc(shot.from)} – {tc(shot.to)}
                    </span>
                    <span className="block text-neutral-500">{shotTags(shot).join(' · ')}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {current.wipes.length > 0 || current.shots.some((shot) => shot.motionPeak !== null) ? (
            <div className="mt-1.5 text-xs text-neutral-400">
              <h4 className="mb-0.5 text-neutral-500">Cut points</h4>
              <ul aria-label="Cut points" className="flex flex-wrap gap-1">
                {current.wipes.map((wipe) => (
                  <li key={`wipe-${String(wipe.frame)}`}>
                    <button
                      type="button"
                      className={button}
                      title="The lens is covered here — a hidden cut point"
                      onClick={() => {
                        showInSource(item.id, wipe.frame);
                      }}
                    >
                      Lens covered · {tc(wipe.frame)}
                    </button>
                  </li>
                ))}
                {current.shots.flatMap((shot) =>
                  shot.motionPeak === null
                    ? []
                    : [
                        <li key={`peak-${String(shot.motionPeak)}`}>
                          <button
                            type="button"
                            className={button}
                            title="The camera moves fastest here — cut on the action"
                            onClick={() => {
                              if (shot.motionPeak !== null) {
                                showInSource(item.id, shot.motionPeak);
                              }
                            }}
                          >
                            Fastest move · {tc(shot.motionPeak)}
                          </button>
                        </li>,
                      ],
                )}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
