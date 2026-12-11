import { useState } from 'react';
import type { ReactElement } from 'react';

import type { MediaItem } from '../../../../shared/model/media';
import type { Clip, SequenceTimeline } from '../../../../shared/model/timeline';
import { PAUSE_MS, roughCut } from '../../../../shared/rough-cut';
import { toFrames } from '../../../../shared/brand';
import { freshIds } from '../timeline/edits';
import { sendTimelineCommand } from '../timeline/run-action';
import { useTranscript } from './analysis-data';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

/** A transcript rough cut of this clip: drop long pauses and "um"s, as one undoable edit. */
export function TightenSpeech({
  sequence,
  clip,
  item,
}: {
  readonly sequence: SequenceTimeline;
  readonly clip: Clip;
  readonly item: MediaItem | undefined;
}): ReactElement | null {
  const transcript = useTranscript(item);
  const [pauses, setPauses] = useState(true);
  const [fillers, setFillers] = useState(true);
  const mediaRate = item?.info.video?.frameRate;
  if (transcript === null || mediaRate === undefined) {
    return null;
  }
  const rate = sequence.sequence.frameRate;
  const cut = roughCut(transcript, clip, rate, mediaRate, { pauses, fillers });
  const seconds = cut === null ? 0 : (cut.frames * rate.den) / rate.num;
  const parts = [
    cut === null || cut.pauses === 0
      ? null
      : `${String(cut.pauses)} ${cut.pauses === 1 ? 'pause' : 'pauses'}`,
    cut === null || cut.fillers === 0
      ? null
      : `${String(cut.fillers)} “um”${cut.fillers === 1 ? '' : 's'}`,
  ].filter((part) => part !== null);

  return (
    <section className="mt-3 border-t border-neutral-800 pt-2 text-xs" aria-label="Tighten speech">
      <h3 className="mb-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Tighten speech
      </h3>
      {cut === null ? (
        <p className="text-neutral-500">Works on clips at normal speed.</p>
      ) : (
        <>
          <label className="flex items-center gap-2 py-0.5 text-neutral-300">
            <input
              type="checkbox"
              checked={pauses}
              onChange={(event) => {
                setPauses(event.target.checked);
              }}
            />
            Pauses over {(PAUSE_MS / 1000).toFixed(1)} s
          </label>
          <label className="flex items-center gap-2 py-0.5 text-neutral-300">
            <input
              type="checkbox"
              checked={fillers}
              onChange={(event) => {
                setFillers(event.target.checked);
              }}
            />
            “Um”, “uh” and the like
          </label>
          <p className="mt-1 text-neutral-400" data-testid="tighten-summary">
            {cut.ranges.length === 0
              ? 'Nothing to remove.'
              : `Removes ${parts.join(' and ')} — ${seconds.toFixed(1)} s shorter.`}
          </p>
          <button
            type="button"
            className={`${button} mt-1`}
            disabled={cut.ranges.length === 0}
            onClick={() => {
              sendTimelineCommand({
                type: 'timeline.cutRanges',
                sequenceId: sequence.sequence.id,
                clipId: clip.id,
                ranges: cut.ranges.map((range) => ({
                  start: toFrames(range.start),
                  end: toFrames(range.end),
                })),
                newIds: freshIds(Math.min(40_000, cut.ranges.length * 8 + 4)),
              });
            }}
          >
            Tighten
          </button>
        </>
      )}
    </section>
  );
}
