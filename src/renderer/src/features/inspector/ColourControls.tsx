import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { NEUTRAL_COLOUR } from '../../../../shared/colour/grade';
import type { ColourParams } from '../../../../shared/colour/grade';
import { LOOKS, PresetNameSchema } from '../../../../shared/colour/looks';
import type { GradePreset } from '../../../../shared/colour/looks';
import type { Clip } from '../../../../shared/model/timeline';
import { call, inform, setColourPreview } from '../../state/store';
import { ColourAdvanced } from './ColourAdvanced';
import { LutControls } from './LutControls';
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
  const [presets, setPresets] = useState<readonly GradePreset[]>([]);
  const [naming, setNaming] = useState<string | null>(null);
  useEffect(() => {
    void call('grades:list', {}).then((result) => {
      if (result.ok) {
        setPresets(result.value);
      }
    });
  }, []);
  const chosen = (value: string): void => {
    const look = LOOKS.find((candidate) => `look:${candidate.id}` === value);
    const preset = presets.find((candidate) => `preset:${candidate.id}` === value);
    const colour = look?.colour ?? preset?.colour;
    if (colour !== undefined) {
      apply(clips, colour);
    }
  };
  const save = (): void => {
    const name = PresetNameSchema.safeParse(naming ?? '');
    if (!name.success || first?.colour === undefined) {
      return;
    }
    void call('grades:save', { name: name.data, colour: first.colour }).then((result) => {
      if (result.ok) {
        setPresets([...presets, result.value]);
        setNaming(null);
        inform(`Saved the grade as “${result.value.name}”.`);
      }
    });
  };
  const remove = (preset: GradePreset): void => {
    void call('grades:delete', { id: preset.id }).then((result) => {
      if (result.ok) {
        setPresets(presets.filter((candidate) => candidate.id !== preset.id));
      }
    });
  };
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
      <div className="mb-1.5 flex items-center gap-2">
        <select
          aria-label="Look"
          className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-xs text-neutral-200"
          value=""
          title="Apply a starting look to the selected clips, then fine-tune it"
          onChange={(event) => {
            chosen(event.target.value);
          }}
        >
          <option value="">Apply a look…</option>
          <optgroup label="Starting looks">
            {LOOKS.map((look) => (
              <option key={look.id} value={`look:${look.id}`} title={look.description}>
                {look.name}
              </option>
            ))}
          </optgroup>
          {presets.length > 0 ? (
            <optgroup label="Your presets">
              {presets.map((preset) => (
                <option key={preset.id} value={`preset:${preset.id}`}>
                  {preset.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
        {clips.length === 1 && first?.colour !== undefined && naming === null ? (
          <button
            type="button"
            className={button}
            onClick={() => {
              setNaming('');
            }}
          >
            Save as preset…
          </button>
        ) : null}
      </div>
      {naming !== null ? (
        <form
          className="mb-1.5 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <input
            aria-label="Preset name"
            autoFocus
            maxLength={60}
            className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-xs text-neutral-200"
            placeholder="e.g. Forest walk"
            value={naming}
            onChange={(event) => {
              setNaming(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setNaming(null);
              }
            }}
          />
          <button type="submit" className={button} disabled={naming.trim() === ''}>
            Save
          </button>
        </form>
      ) : null}
      {presets.length > 0 ? (
        <details className="mb-1.5 text-xs text-neutral-500">
          <summary className="cursor-pointer">Manage presets</summary>
          <ul className="mt-1">
            {presets.map((preset) => (
              <li key={preset.id} className="flex items-center justify-between py-0.5">
                <span className="truncate text-neutral-300">{preset.name}</span>
                <button
                  type="button"
                  aria-label={`Delete preset ${preset.name}`}
                  className="px-1 text-neutral-500 hover:text-white"
                  onClick={() => {
                    remove(preset);
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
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
      {clips.length === 1 && first !== undefined ? (
        <LutControls
          value={first.colour ?? NEUTRAL_COLOUR}
          onCommit={(colour) => {
            apply([first], colour);
          }}
        />
      ) : null}
      {clips.length === 1 && first !== undefined ? (
        <ColourAdvanced
          value={first.colour ?? NEUTRAL_COLOUR}
          onPreview={(colour) => {
            setColourPreview({ clipId: first.id, colour });
          }}
          onCommit={(colour) => {
            setColourPreview(null);
            apply([first], colour);
          }}
        />
      ) : null}
    </section>
  );
}

/** The basic sliders' fields (the curves, HSL and wheels have their own controls). */
type BasicKey = Exclude<keyof ColourParams, 'curves' | 'hsl' | 'wheels' | 'lut'>;

interface SliderSpec {
  readonly key: BasicKey;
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
