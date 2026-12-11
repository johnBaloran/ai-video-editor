import type { ReactElement } from 'react';

import { cutFlow, shotAt } from '../../../../shared/analysis/cut-points';
import type { CutFlow as Flow } from '../../../../shared/analysis/cut-points';
import { CAMERA_MOVES } from '../../../../shared/analysis/shots';
import type { Direction } from '../../../../shared/analysis/shots';
import type { MediaItem } from '../../../../shared/model/media';
import type { Clip, SequenceTimeline } from '../../../../shared/model/timeline';
import { sourceUnits } from '../../../../shared/timeline/speed';
import { call } from '../../state/store';
import { useFootageAnalysis } from './analysis-data';

const FLOW_TEXT: Readonly<Record<Flow, string>> = {
  match: 'Smooth — both move the same way',
  clash: 'Jarring — they move opposite ways',
  neutral: 'Fine — no movement to match',
};

/** The source frame a clip shows at a frame offset into it. */
function sourceFrameAt(
  sequence: SequenceTimeline,
  clip: Clip,
  item: MediaItem,
  offset: number,
): number | null {
  const video = item.info.video;
  if (video === null) {
    return null;
  }
  return (
    clip.sourceIn + sourceUnits(clip, offset, sequence.sequence.frameRate, video.frameRate, 'floor')
  );
}

/**
 * How the cut out of this clip into the next one on its track flows, judged by which way each
 * picture moves at the cut (from footage analysis).
 */
export function CutFlow({
  sequence,
  clip,
  items,
}: {
  readonly sequence: SequenceTimeline;
  readonly clip: Clip;
  readonly items: ReadonlyMap<string, MediaItem>;
}): ReactElement | null {
  const end = clip.start + clip.duration;
  const next = sequence.clips
    .filter((other) => other.trackId === clip.trackId && other.start >= end)
    .sort((a, b) => a.start - b.start)[0];
  const item = items.get(clip.mediaId);
  const nextItem = next === undefined ? undefined : items.get(next.mediaId);
  const out = useFootageAnalysis(item);
  const into = useFootageAnalysis(nextItem);
  if (next === undefined || item === undefined || nextItem === undefined) {
    return null;
  }
  const missing = [item, nextItem].filter(
    (candidate) => candidate.derived.shots?.status !== 'ready',
  );
  const outFrame = sourceFrameAt(sequence, clip, item, clip.duration - 1);
  const intoFrame = sourceFrameAt(sequence, next, nextItem, 0);
  const moving = (direction: Direction | undefined): string =>
    direction === undefined ? '?' : CAMERA_MOVES[direction];
  const outShot = out === null || outFrame === null ? undefined : shotAt(out, outFrame);
  const intoShot = into === null || intoFrame === null ? undefined : shotAt(into, intoFrame);

  return (
    <section className="mt-3 border-t border-neutral-800 pt-2 text-xs" aria-label="Cut flow">
      <h3 className="mb-1 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Cut into next clip
      </h3>
      {missing.length > 0 ? (
        <div className="text-neutral-500">
          <p>Analyse both clips’ shots to see how this cut flows.</p>
          <button
            type="button"
            className="mt-1 rounded border border-neutral-700 px-2 py-1 text-neutral-200 hover:bg-neutral-800"
            onClick={() => {
              void call('media:analyseShots', {
                mediaIds: missing.map((candidate) => candidate.id),
              });
            }}
          >
            Analyse shots
          </button>
        </div>
      ) : outShot === undefined || intoShot === undefined ? (
        <p className="text-neutral-500">Loading…</p>
      ) : (
        <p className="text-neutral-300" data-testid="cut-flow">
          {moving(outShot.direction)} → {moving(intoShot.direction)} ·{' '}
          <span
            className={
              cutFlow(outShot.direction, intoShot.direction) === 'clash'
                ? 'text-amber-400'
                : 'text-neutral-400'
            }
          >
            {FLOW_TEXT[cutFlow(outShot.direction, intoShot.direction)]}
          </span>
        </p>
      )}
    </section>
  );
}
