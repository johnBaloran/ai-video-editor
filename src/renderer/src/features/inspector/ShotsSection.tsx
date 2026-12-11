import { useState } from 'react';
import type { ReactElement } from 'react';

import {
  CUT_POINT_HINTS,
  CUT_POINT_LABELS,
  cutPoints,
} from '../../../../shared/analysis/cut-points';
import { DESCRIPTION_MAX } from '../../../../shared/ai/describe';
import type { StoredNote } from '../../../../shared/analysis/search';
import { shotTags } from '../../../../shared/analysis/shots';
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
import { useAiReady, useDescriptions, useFootageAnalysis, usePoseMoments } from './analysis-data';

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
  const current = useFootageAnalysis(item);
  const pose = usePoseMoments(item);
  const descriptions = useDescriptions(item);
  const aiReady = useAiReady();
  const [confirming, setConfirming] = useState(false);
  const describing = useAppState((state) =>
    state.jobs.some(
      (candidate) =>
        candidate.kind === 'describe' &&
        (candidate.status === 'running' || candidate.status === 'queued') &&
        candidate.label.endsWith(item.fileName),
    ),
  );
  const version = derived?.status === 'ready' ? derived.version : null;

  const video = item.info.video;
  if (video === null || item.info.durationUs === 0) {
    return null;
  }
  const rate = video.frameRate;
  const busy = job !== undefined || derived?.status === 'pending';
  const analyse = (): void => {
    void call('media:analyseShots', { mediaIds: [item.id] });
  };
  const tc = (frame: number): string => formatTimecode(toFrames(frame), rate);
  const points = current === null ? [] : cutPoints(current, pose);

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
                <ShotDescription note={descriptions.find((note) => note.from === shot.from)} />
              </li>
            ))}
          </ul>
          <DescribeControls
            ready={aiReady}
            busy={describing}
            confirming={confirming}
            count={current.shots.length}
            sheet={version === null ? null : mediaUrl('shotsheet', item.id, version)}
            onAsk={() => {
              setConfirming(true);
            }}
            onCancel={() => {
              setConfirming(false);
            }}
            onSend={() => {
              setConfirming(false);
              void call('ai:describeShots', { mediaId: item.id });
            }}
          />
          {points.length > 0 ? (
            <div className="mt-1.5 text-xs text-neutral-400">
              <h4 className="mb-0.5 text-neutral-500">Cut points</h4>
              <ul aria-label="Cut points" className="flex flex-wrap gap-1">
                {points.map((point) => (
                  <li key={`${point.kind}-${String(point.frame)}`}>
                    <button
                      type="button"
                      className={button}
                      title={CUT_POINT_HINTS[point.kind]}
                      onClick={() => {
                        showInSource(item.id, point.frame);
                      }}
                    >
                      {CUT_POINT_LABELS[point.kind]} · {tc(point.frame)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

function ShotDescription({ note }: { readonly note: StoredNote | undefined }): ReactElement | null {
  if (note === undefined) {
    return null;
  }
  return (
    <input
      aria-label="Shot description"
      key={note.text}
      defaultValue={note.text}
      maxLength={DESCRIPTION_MAX}
      className="mt-0.5 ml-1 w-[calc(100%-0.25rem)] rounded border border-transparent bg-transparent px-1 py-0.5 text-xs text-neutral-300 hover:border-neutral-700 focus:border-sky-600 focus:bg-neutral-950 focus:outline-none"
      onBlur={(event) => {
        const text = event.target.value;
        if (text !== note.text) {
          void call('footage:editDescription', { id: note.id, text });
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/** Asking Claude to describe the shots: what will be sent is shown before anything is. */
function DescribeControls({
  ready,
  busy,
  confirming,
  count,
  sheet,
  onAsk,
  onCancel,
  onSend,
}: {
  readonly ready: boolean | null;
  readonly busy: boolean;
  readonly confirming: boolean;
  readonly count: number;
  readonly sheet: string | null;
  readonly onAsk: () => void;
  readonly onCancel: () => void;
  readonly onSend: () => void;
}): ReactElement | null {
  if (ready === null) {
    return null;
  }
  if (!ready) {
    return (
      <p className="mt-1.5 text-xs text-neutral-500">
        Turn on AI and add your Claude key in Settings (⌘,) to describe shots, so you can search for
        what’s in them.
      </p>
    );
  }
  if (busy) {
    return (
      <p className="mt-1.5 text-xs text-neutral-500" role="status">
        Describing shots with Claude…
      </p>
    );
  }
  if (!confirming) {
    return (
      <button type="button" className={`${button} mt-1.5`} onClick={onAsk}>
        Describe with Claude…
      </button>
    );
  }
  return (
    <div
      className="mt-1.5 rounded border border-sky-800 bg-sky-950/40 p-2 text-xs text-neutral-300"
      role="group"
      aria-label="Send to Claude"
    >
      <p>
        This sends {count} still {count === 1 ? 'frame' : 'frames'} (512 px, one per shot) and their
        timecodes to Claude (Anthropic) to describe each shot. Nothing else — no video, no sound, no
        file locations.
      </p>
      {sheet === null ? null : (
        <img src={sheet} alt="The frames that will be sent" className="mt-1.5 w-full rounded-sm" />
      )}
      <div className="mt-1.5 flex gap-1.5">
        <button type="button" className={button} onClick={onSend}>
          Send to Claude
        </button>
        <button type="button" className={button} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
