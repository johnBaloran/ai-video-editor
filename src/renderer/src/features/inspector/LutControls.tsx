import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { withoutLut } from '../../../../shared/colour/grade';
import type { ColourParams } from '../../../../shared/colour/grade';
import type { LutInfo } from '../../../../shared/colour/luts';
import { call, inform } from '../../state/store';

const field =
  'min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-xs text-neutral-200';
const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800';

/** An imported .cube LUT under the grade: pick one, import one, set its strength. */
export function LutControls({
  value,
  onCommit,
}: {
  readonly value: ColourParams;
  readonly onCommit: (value: ColourParams) => void;
}): ReactElement {
  const [luts, setLuts] = useState<readonly LutInfo[]>([]);
  useEffect(() => {
    void call('luts:list', {}).then((result) => {
      if (result.ok) {
        setLuts(result.value);
      }
    });
  }, []);
  const set = (lut: ColourParams['lut']): void => {
    onCommit(lut === undefined ? withoutLut(value) : { ...value, lut });
  };
  const strength = value.lut?.strength ?? 1;
  return (
    <div className="mb-1.5" aria-label="LUT">
      <div className="flex items-center gap-2">
        <select
          aria-label="LUT"
          className={field}
          value={value.lut?.id ?? ''}
          onChange={(event) => {
            const id = event.target.value;
            set(id === '' ? undefined : { id, strength });
          }}
        >
          <option value="">No LUT</option>
          {luts.map((lut) => (
            <option key={lut.id} value={lut.id}>
              {lut.name} ({lut.size}³)
            </option>
          ))}
        </select>
        <button
          type="button"
          className={button}
          title="Import a .cube LUT into this project (the file itself is left untouched)"
          onClick={() => {
            void call('luts:import', {}).then((result) => {
              if (result.ok && result.value !== null) {
                const lut = result.value;
                setLuts([...luts, lut]);
                set({ id: lut.id, strength: 1 });
                inform(`Imported the LUT “${lut.name}”.`);
              }
            });
          }}
        >
          Import .cube…
        </button>
      </div>
      {value.lut === undefined ? null : (
        <label className="mt-1 flex items-center gap-2 text-xs text-neutral-400">
          <span className="w-12">Strength</span>
          <input
            type="range"
            aria-label="LUT strength"
            min={0}
            max={1}
            step={0.05}
            key={String(strength)}
            defaultValue={strength}
            className="flex-1 accent-sky-500"
            onPointerUp={(event) => {
              const next = Number(event.currentTarget.value);
              if (value.lut !== undefined && next !== strength) {
                set({ id: value.lut.id, strength: next });
              }
            }}
            onKeyUp={(event) => {
              const next = Number(event.currentTarget.value);
              if (value.lut !== undefined && next !== strength) {
                set({ id: value.lut.id, strength: next });
              }
            }}
          />
          <span className="w-10 text-right font-mono text-neutral-200">
            {Math.round(strength * 100)}%
          </span>
        </label>
      )}
    </div>
  );
}
