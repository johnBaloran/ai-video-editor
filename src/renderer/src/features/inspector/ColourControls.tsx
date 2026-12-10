import { useState } from 'react';
import type { ReactElement } from 'react';

import { NEUTRAL_COLOUR } from '../../../../shared/colour/grade';
import type { ColourParams } from '../../../../shared/colour/grade';
import type { Clip } from '../../../../shared/model/timeline';
import { setColourPreview } from '../../state/store';
import { sendTimelineCommand } from '../timeline/run-action';

interface ColourControlsProps {
  readonly sequenceId: string;
  /** Selected clips on video tracks. */
  readonly clips: readonly Clip[];
}

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

/** Basic grade: sliders for a single clip, Reset (and Copy to the others) for a selection. */
export function ColourControls({ sequenceId, clips }: ColourControlsProps): ReactElement {
  const apply = (targets: readonly Clip[], colour: ColourParams | null): void => {
    if (targets.length > 0) {
      sendTimelineCommand({
        type: 'clip.colour',
        sequenceId,
        clipIds: targets.map((clip) => clip.id),
        colour,
      });
    }
  };
  const [first] = clips;
  const graded = clips.some((clip) => clip.colour !== undefined);
  return (
    <section className="mt-3 border-t border-neutral-800 pt-2" aria-label="Colour">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
          Colour
        </h3>
        <div className="flex gap-2">
          {clips.length > 1 && first?.colour !== undefined ? (
            <button
              type="button"
              className={button}
              title="Give every selected clip the first clip's grade"
              onClick={() => {
                apply(clips, first.colour ?? null);
              }}
            >
              Match first
            </button>
          ) : null}
          <button
            type="button"
            className={button}
            disabled={!graded}
            onClick={() => {
              apply(
                clips.filter((clip) => clip.colour !== undefined),
                null,
              );
            }}
          >
            Reset
          </button>
        </div>
      </div>
      {clips.length === 1 && first !== undefined ? (
        // Keyed so the sliders follow the committed grade (e.g. after undo).
        <Sliders
          key={JSON.stringify(first.colour ?? null)}
          clip={first}
          onCommit={(colour) => {
            apply([first], colour);
          }}
        />
      ) : null}
    </section>
  );
}

interface SliderSpec {
  readonly key: keyof ColourParams;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

const GROUPS: readonly (readonly SliderSpec[])[] = [
  [
    { key: 'exposure', label: 'Exposure', min: -4, max: 4, step: 0.05 },
    { key: 'brightness', label: 'Brightness', min: -100, max: 100, step: 1 },
    { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1 },
  ],
  [
    { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1 },
    { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1 },
    { key: 'whites', label: 'Whites', min: -100, max: 100, step: 1 },
    { key: 'blacks', label: 'Blacks', min: -100, max: 100, step: 1 },
  ],
  [
    { key: 'temperature', label: 'Temperature', min: -100, max: 100, step: 1 },
    { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1 },
    { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1 },
    { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, step: 1 },
  ],
];

function Sliders({
  clip,
  onCommit,
}: {
  readonly clip: Clip;
  readonly onCommit: (colour: ColourParams) => void;
}): ReactElement {
  const [value, setValue] = useState<ColourParams>(clip.colour ?? NEUTRAL_COLOUR);
  const commit = (): void => {
    setColourPreview(null);
    if (JSON.stringify(value) !== JSON.stringify(clip.colour ?? NEUTRAL_COLOUR)) {
      onCommit(value);
    }
  };
  const change = (next: ColourParams): void => {
    setValue(next);
    setColourPreview({ clipId: clip.id, colour: next });
  };
  return (
    <div>
      {GROUPS.map((group, index) => (
        <div key={index} className="border-b border-neutral-800/60 py-1 last:border-b-0">
          {group.map((spec) => (
            <label
              key={spec.key}
              className="flex items-center gap-2 py-0.5 text-xs text-neutral-400"
            >
              <span className="w-20">{spec.label}</span>
              <input
                type="range"
                aria-label={spec.label}
                min={spec.min}
                max={spec.max}
                step={spec.step}
                value={value[spec.key]}
                className="flex-1 accent-sky-500"
                onChange={(event) => {
                  change({ ...value, [spec.key]: Number(event.target.value) });
                }}
                // Double-click puts one adjustment back to zero.
                onDoubleClick={() => {
                  const next = { ...value, [spec.key]: 0 };
                  setValue(next);
                  setColourPreview(null);
                  onCommit(next);
                }}
                onPointerUp={commit}
                onKeyUp={commit}
                onBlur={commit}
              />
              <span className="w-10 text-right font-mono text-neutral-200">
                {spec.key === 'exposure' ? value.exposure.toFixed(2) : String(value[spec.key])}
              </span>
            </label>
          ))}
        </div>
      ))}
    </div>
  );
}
