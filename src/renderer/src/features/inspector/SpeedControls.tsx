import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import { MAX_SPEED, MIN_SPEED } from '../../../../shared/model/timeline';
import type { Clip, SequenceTimeline, Speed } from '../../../../shared/model/timeline';
import { sendTimelineCommand } from '../timeline/run-action';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800';
const field =
  'w-16 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-xs text-neutral-200';

/** Ramp shapes over a clip of `length` frames (eased, so speed changes feel natural). */
function ramp(length: number, shape: 'up' | 'down' | 'fastSlowFast'): Speed {
  const at = (fraction: number): number => Math.max(1, Math.round(length * fraction));
  const keys =
    shape === 'up'
      ? [
          { frame: 0, speed: 0.5 },
          { frame: at(1), speed: 2 },
        ]
      : shape === 'down'
        ? [
            { frame: 0, speed: 2 },
            { frame: at(1), speed: 0.5 },
          ]
        : [
            { frame: 0, speed: 2.5 },
            { frame: at(0.35), speed: 0.4 },
            { frame: Math.max(at(0.35) + 1, at(0.65)), speed: 0.4 },
            { frame: Math.max(at(0.35) + 2, at(1)), speed: 2.5 },
          ];
  return {
    ease: 'smooth',
    keys: keys.map((key) => ({ frame: toFrames(key.frame), speed: key.speed })),
  };
}

function describe(speed: Speed | undefined): string {
  if (speed === undefined) {
    return 'Normal (100%)';
  }
  const [first] = speed.keys;
  return speed.keys.length === 1 && first !== undefined
    ? `Constant ${String(Math.round(first.speed * 100))}%`
    : `Ramp ${speed.keys.map((key) => `${String(Math.round(key.speed * 100))}%`).join(' → ')}`;
}

/** Speed for a clip and its linked partners: constant (same footage, new length) or ramps. */
export function SpeedControls({
  sequence,
  clip,
}: {
  readonly sequence: SequenceTimeline;
  readonly clip: Clip;
}): ReactElement {
  const group = sequence.clips
    .filter(
      (other) => other.id === clip.id || (clip.linkId !== null && other.linkId === clip.linkId),
    )
    .map((other) => other.id);
  const send = (speed: Speed | null, keepSource: boolean): void => {
    sendTimelineCommand({
      type: 'clip.speed',
      sequenceId: sequence.sequence.id,
      clipIds: group,
      speed,
      keepSource,
    });
  };
  const [first] = clip.speed?.keys ?? [];
  const constant = clip.speed === undefined ? 100 : Math.round((first?.speed ?? 1) * 100);
  return (
    <section className="mt-3 border-t border-neutral-800 pt-2" aria-label="Speed">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Speed
      </h3>
      <p className="mb-1.5 text-xs text-neutral-300" data-testid="speed-summary">
        {describe(clip.speed)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1 text-xs text-neutral-400">
          <input
            aria-label="Speed percent"
            type="number"
            min={MIN_SPEED * 100}
            max={MAX_SPEED * 100}
            className={field}
            key={String(constant) + String(clip.speed?.keys.length ?? 0)}
            defaultValue={constant}
            title="Constant speed: the same footage plays in a new length"
            onBlur={(event) => {
              const percent = Math.round(Number(event.target.value));
              if (!Number.isFinite(percent)) {
                return;
              }
              const value = Math.min(MAX_SPEED, Math.max(MIN_SPEED, percent / 100));
              if (clip.speed?.keys.length === 1 && value === first?.speed) {
                return;
              }
              send(
                value === 1
                  ? null
                  : { ease: 'linear', keys: [{ frame: toFrames(0), speed: value }] },
                true,
              );
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.currentTarget.blur();
              }
            }}
          />
          %
        </label>
        <button
          type="button"
          className={button}
          disabled={clip.speed === undefined}
          onClick={() => {
            send(null, true);
          }}
        >
          Normal
        </button>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-2" aria-label="Speed ramps">
        {(
          [
            ['up', 'Ramp up'],
            ['down', 'Ramp down'],
            ['fastSlowFast', 'Fast–slow–fast'],
          ] as const
        ).map(([shape, label]) => (
          <button
            key={shape}
            type="button"
            className={button}
            title="Keeps the clip's length; plays more or less footage"
            onClick={() => {
              send(ramp(clip.duration, shape), false);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
