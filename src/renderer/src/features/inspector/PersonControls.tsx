import type { ReactElement } from 'react';

import { DEFAULT_PERSON, PERSON_FILLS, addFix } from '../../../../shared/masks/person';
import type { PersonFill, PersonParams } from '../../../../shared/masks/person';
import type { MediaItem } from '../../../../shared/model/media';
import type { Clip, SequenceTimeline } from '../../../../shared/model/timeline';
import { sourceUnits } from '../../../../shared/timeline/speed';
import { call, useAppState } from '../../state/store';
import { sendTimelineCommand } from '../timeline/run-action';
import { Slider } from './Slider';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

const FILL_LABELS: Readonly<Record<PersonFill, string>> = {
  none: 'None',
  white: 'White',
  grey: 'See-through grey',
};

/** A video clip's person mask: make it, put the person in front of text, fill them, fix edges. */
export function PersonControls({
  sequence,
  clip,
  item,
}: {
  readonly sequence: SequenceTimeline;
  readonly clip: Clip;
  readonly item: MediaItem | undefined;
}): ReactElement | null {
  const playhead = useAppState((state) => state.timelineView.playhead);
  const job = useAppState((state) =>
    state.jobs.find(
      (candidate) =>
        candidate.kind === 'mask' &&
        (candidate.status === 'running' || candidate.status === 'queued') &&
        item !== undefined &&
        candidate.label.endsWith(item.fileName),
    ),
  );
  const video = item?.info.video ?? null;
  if (item === undefined || video === null || item.info.durationUs === 0) {
    return null;
  }
  const person = clip.person ?? DEFAULT_PERSON;
  const status = item.derived.mask?.status;
  const send = (next: PersonParams): void => {
    sendTimelineCommand({
      type: 'clip.person',
      sequenceId: sequence.sequence.id,
      clipIds: [clip.id],
      person: next,
    });
  };
  const make = (): void => {
    void call('media:makeMasks', { mediaIds: [item.id] });
  };
  const offset = playhead - clip.start;
  const inside = offset >= 0 && offset < clip.duration;
  const sourceFrame =
    clip.sourceIn +
    sourceUnits(clip, offset, sequence.sequence.frameRate, video.frameRate, 'floor');
  const fps = video.frameRate.num / video.frameRate.den;
  const busy = job !== undefined || status === 'pending';

  return (
    <section className="mt-3 border-t border-neutral-800 pt-2" aria-label="Person">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
          Person
        </h3>
        <button
          type="button"
          className={button}
          disabled={clip.person === undefined}
          onClick={() => {
            sendTimelineCommand({
              type: 'clip.person',
              sequenceId: sequence.sequence.id,
              clipIds: [clip.id],
              person: null,
            });
          }}
        >
          Reset
        </button>
      </div>
      {status !== 'ready' ? (
        <div className="text-xs text-neutral-400">
          <button type="button" className={button} disabled={busy} onClick={make}>
            Find the person
          </button>
          <p className="mt-1 text-neutral-500" role="status">
            {busy
              ? `Finding the person… ${job?.progress === null || job === undefined ? '' : `${String(Math.round(job.progress * 100))}%`}`
              : status === 'failed'
                ? `Couldn’t find the person: ${item.derived.mask?.error ?? 'unknown error'}`
                : 'Cuts the person out of every frame, on this Mac — for text behind them or a silhouette.'}
          </p>
        </div>
      ) : (
        <>
          <label className="flex items-center gap-2 py-0.5 text-xs text-neutral-300">
            <input
              type="checkbox"
              checked={person.front}
              onChange={(event) => {
                send({ ...person, front: event.target.checked });
              }}
            />
            Person in front of text
          </label>
          <label className="flex items-center gap-2 py-0.5 text-xs text-neutral-400">
            <span className="w-12">Fill</span>
            <select
              aria-label="Person fill"
              className="flex-1 rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-xs text-neutral-200"
              value={person.fill}
              onChange={(event) => {
                const fill = PERSON_FILLS.find((candidate) => candidate === event.target.value);
                if (fill !== undefined) {
                  send({ ...person, fill });
                }
              }}
            >
              {PERSON_FILLS.map((fill) => (
                <option key={fill} value={fill}>
                  {FILL_LABELS[fill]}
                </option>
              ))}
            </select>
          </label>
          <Slider
            key={`soften:${String(person.soften)}`}
            label="Soften"
            unit="px"
            min={0}
            max={12}
            step={1}
            value={person.soften}
            title="Blur the edge of the cut-out"
            onCommit={(soften) => {
              send({ ...person, soften });
            }}
          />
          <Slider
            key={`grow:${String(person.grow)}`}
            label="Edge"
            unit="px"
            min={-12}
            max={12}
            step={1}
            value={person.grow}
            title="Shrink (−) or expand (+) the cut-out"
            onCommit={(grow) => {
              send({ ...person, grow });
            }}
          />
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <button
              type="button"
              className={button}
              disabled={!inside}
              title="Don’t cut the person out on this frame (a bad mask)"
              onClick={() => {
                send({ ...person, fixes: addFix(person.fixes, sourceFrame, 'hide') });
              }}
            >
              Hide mask here
            </button>
            <button
              type="button"
              className={button}
              disabled={!inside}
              title="Use the previous frame’s mask on this frame"
              onClick={() => {
                send({ ...person, fixes: addFix(person.fixes, sourceFrame, 'hold') });
              }}
            >
              Hold mask here
            </button>
            <button type="button" className={button} disabled={busy} onClick={make}>
              Find again
            </button>
          </div>
          {person.fixes.length > 0 ? (
            <ul className="mt-1 text-xs text-neutral-400" aria-label="Mask fixes">
              {person.fixes.map((fix, index) => (
                <li
                  key={`${String(fix.from)}-${fix.action}`}
                  className="flex items-center gap-2 py-0.5"
                >
                  <span className="flex-1">
                    {fix.action === 'hide' ? 'Hidden' : 'Held'} {(fix.from / fps).toFixed(2)}–
                    {((fix.to + 1) / fps).toFixed(2)} s
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove fix ${String(index + 1)}`}
                    className="px-1 text-neutral-500 hover:text-white"
                    onClick={() => {
                      send({ ...person, fixes: person.fixes.filter((_, at) => at !== index) });
                    }}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}
