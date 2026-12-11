import { useState } from 'react';
import type { ReactElement } from 'react';

/** A labelled range input that commits once, when released. */
export function Slider({
  label,
  unit,
  min,
  max,
  step,
  value,
  title,
  onCommit,
}: {
  readonly label: string;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly title?: string;
  readonly onCommit: (value: number) => void;
}): ReactElement {
  const [current, setCurrent] = useState(value);
  const commit = (): void => {
    if (current !== value) {
      onCommit(current);
    }
  };
  return (
    <label className="flex items-center gap-2 py-0.5 text-xs text-neutral-400" title={title}>
      <span className="w-12">{label}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={current}
        className="flex-1 accent-sky-500"
        onChange={(event) => {
          setCurrent(Number(event.target.value));
        }}
        onDoubleClick={() => {
          setCurrent(0);
          onCommit(0);
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="w-14 text-right font-mono text-neutral-200">
        {current > 0 ? '+' : ''}
        {current} {unit}
      </span>
    </label>
  );
}
