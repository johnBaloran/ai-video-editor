import { useState } from 'react';
import type { PointerEvent, ReactElement } from 'react';

import { evalCurve, HSL_BANDS, NEUTRAL_WHEEL, STRAIGHT } from '../../../../shared/colour/advanced';
import type {
  CurvePoint,
  Curves,
  Hsl,
  HslBand,
  Wheel,
  Wheels,
} from '../../../../shared/colour/advanced';
import type { ColourParams } from '../../../../shared/colour/grade';

const ZERO_BAND = { hue: 0, saturation: 0, lightness: 0 };
const FLAT_HSL: Hsl = {
  red: ZERO_BAND,
  orange: ZERO_BAND,
  yellow: ZERO_BAND,
  green: ZERO_BAND,
  aqua: ZERO_BAND,
  blue: ZERO_BAND,
  purple: ZERO_BAND,
  magenta: ZERO_BAND,
};
const STRAIGHT_CURVES: Curves = {
  master: STRAIGHT,
  red: STRAIGHT,
  green: STRAIGHT,
  blue: STRAIGHT,
};
const FLAT_WHEELS: Wheels = { lift: NEUTRAL_WHEEL, gamma: NEUTRAL_WHEEL, gain: NEUTRAL_WHEEL };

interface AdvancedProps {
  readonly value: ColourParams;
  /** Live preview while dragging (not an edit). */
  readonly onPreview: (value: ColourParams) => void;
  /** One undoable edit, when a drag or change ends. */
  readonly onCommit: (value: ColourParams) => void;
}

/** Curves, HSL and colour wheels for one clip. */
export function ColourAdvanced(props: AdvancedProps): ReactElement {
  return (
    <div className="mt-1 space-y-1">
      <Panel title="Curves">
        <CurveEditor {...props} />
      </Panel>
      <Panel title="HSL">
        <HslEditor {...props} />
      </Panel>
      <Panel title="Colour wheels">
        <WheelsEditor {...props} />
      </Panel>
    </div>
  );
}

function Panel({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactElement;
}): ReactElement {
  return (
    <details className="rounded border border-neutral-800">
      <summary className="cursor-pointer px-2 py-1 text-xs text-neutral-300">{title}</summary>
      <div className="px-2 pb-2">{children}</div>
    </details>
  );
}

// --- curves -----------------------------------------------------------------------------------

const CHANNELS = [
  ['master', 'Master', '#e5e5e5'],
  ['red', 'Red', '#f87171'],
  ['green', 'Green', '#4ade80'],
  ['blue', 'Blue', '#60a5fa'],
] as const;
const SIZE = 168;

function CurveEditor({ value, onPreview, onCommit }: AdvancedProps): ReactElement {
  const [channel, setChannel] = useState<keyof Curves>('master');
  const curves = value.curves ?? STRAIGHT_CURVES;
  const points = curves[channel];
  const colour = CHANNELS.find(([key]) => key === channel)?.[2] ?? '#fff';
  const withPoints = (next: readonly CurvePoint[]): ColourParams => ({
    ...value,
    curves: { ...curves, [channel]: next },
  });
  const toPoint = (event: PointerEvent<SVGSVGElement>): CurvePoint => {
    const box = event.currentTarget.getBoundingClientRect();
    const clamp = (v: number): number => Math.min(1, Math.max(0, v));
    return {
      x: clamp((event.clientX - box.left) / box.width),
      y: clamp(1 - (event.clientY - box.top) / box.height),
    };
  };
  /** Drags point `index` of `base` until the pointer is released, then commits once. */
  const drag = (
    base: readonly CurvePoint[],
    index: number,
    svg: SVGSVGElement,
    pointerId: number,
  ): void => {
    svg.setPointerCapture(pointerId);
    let latest = base;
    const move = (event: globalThis.PointerEvent): void => {
      const box = svg.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
      const y = Math.min(1, Math.max(0, 1 - (event.clientY - box.top) / box.height));
      const low = (base[index - 1]?.x ?? -0.01) + 0.01;
      const high = (base[index + 1]?.x ?? 1.01) - 0.01;
      // The end points keep their x (black and white inputs); inner ones stay between neighbours.
      const fixedX =
        index === 0 ? 0 : index === base.length - 1 ? 1 : Math.min(high, Math.max(low, x));
      latest = base.map((point, at) => (at === index ? { x: fixedX, y } : point));
      onPreview(withPoints(latest));
    };
    const up = (): void => {
      svg.removeEventListener('pointermove', move);
      svg.removeEventListener('pointerup', up);
      onCommit(withPoints(latest));
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerup', up);
  };
  const path = Array.from({ length: 65 }, (_, i) => {
    const x = i / 64;
    return `${i === 0 ? 'M' : 'L'}${(x * SIZE).toFixed(1)},${((1 - evalCurve(points, x)) * SIZE).toFixed(1)}`;
  }).join(' ');
  return (
    <div>
      <div className="mb-1 flex gap-1" role="tablist" aria-label="Curve channel">
        {CHANNELS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={channel === key}
            className={`rounded px-1.5 py-0.5 text-[11px] ${channel === key ? 'bg-neutral-700 text-white' : 'text-neutral-400 hover:bg-neutral-800'}`}
            onClick={() => {
              setChannel(key);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <svg
        aria-label={`${channel} curve`}
        width={SIZE}
        height={SIZE}
        className="touch-none rounded bg-neutral-950"
        onPointerDown={(event) => {
          // Click empty space: add a point on the curve there (up to 16).
          const hit =
            event.target instanceof Element ? event.target.getAttribute('data-index') : null;
          if (hit !== null || points.length >= 16) {
            return;
          }
          const at = toPoint(event);
          const index = points.findIndex((point) => point.x > at.x);
          if (index <= 0) {
            return;
          }
          const next = [
            ...points.slice(0, index),
            { x: at.x, y: evalCurve(points, at.x) },
            ...points.slice(index),
          ];
          // Press on the curve and drag: the new point is placed and moved in one gesture (a
          // point left on the straight line changes nothing, so it isn't kept).
          onPreview(withPoints(next));
          drag(next, index, event.currentTarget, event.pointerId);
        }}
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <g key={f} stroke="#262626">
            <line x1={f * SIZE} y1={0} x2={f * SIZE} y2={SIZE} />
            <line x1={0} y1={f * SIZE} x2={SIZE} y2={f * SIZE} />
          </g>
        ))}
        <line x1={0} y1={SIZE} x2={SIZE} y2={0} stroke="#404040" strokeDasharray="3 3" />
        <path d={path} fill="none" stroke={colour} strokeWidth={1.5} />
        {points.map((point, index) => (
          <circle
            key={index}
            data-index={index}
            cx={point.x * SIZE}
            cy={(1 - point.y) * SIZE}
            r={5}
            fill={colour}
            stroke="#000"
            className="cursor-grab"
            onPointerDown={(event) => {
              event.stopPropagation();
              const svg = event.currentTarget.ownerSVGElement;
              if (svg !== null) {
                drag(points, index, svg, event.pointerId);
              }
            }}
            onDoubleClick={() => {
              if (index > 0 && index < points.length - 1) {
                onCommit(withPoints(points.filter((_, at) => at !== index)));
              }
            }}
          />
        ))}
      </svg>
      <p className="mt-1 text-[10px] text-neutral-600">
        Drag points · click to add · double-click to remove
      </p>
    </div>
  );
}

// --- HSL --------------------------------------------------------------------------------------

const BAND_COLOURS: Readonly<Record<HslBand, string>> = {
  red: '#ef4444',
  orange: '#f97316',
  yellow: '#eab308',
  green: '#22c55e',
  aqua: '#06b6d4',
  blue: '#3b82f6',
  purple: '#8b5cf6',
  magenta: '#d946ef',
};

function HslEditor({ value, onPreview, onCommit }: AdvancedProps): ReactElement {
  const [band, setBand] = useState<HslBand>('orange');
  const hsl = value.hsl ?? FLAT_HSL;
  const current = hsl[band];
  const change = (key: keyof typeof ZERO_BAND, amount: number): ColourParams => ({
    ...value,
    hsl: { ...hsl, [band]: { ...current, [key]: amount } },
  });
  return (
    <div>
      <div className="mb-1 flex gap-1" role="radiogroup" aria-label="Colour range">
        {HSL_BANDS.map(([name]) => (
          <button
            key={name}
            type="button"
            role="radio"
            aria-checked={band === name}
            aria-label={name}
            title={name}
            className={`h-5 w-5 rounded-full border-2 ${band === name ? 'border-white' : 'border-transparent'}`}
            style={{ background: BAND_COLOURS[name] }}
            onClick={() => {
              setBand(name);
            }}
          />
        ))}
      </div>
      {(
        [
          ['hue', 'Hue', -30, 30],
          ['saturation', 'Saturation', -100, 100],
          ['lightness', 'Lightness', -100, 100],
        ] as const
      ).map(([key, label, min, max]) => (
        <Range
          key={`${band}:${key}:${String(current[key])}`}
          label={label}
          ariaLabel={`${band} ${label.toLowerCase()}`}
          min={min}
          max={max}
          value={current[key]}
          onPreview={(amount) => {
            onPreview(change(key, amount));
          }}
          onCommit={(amount) => {
            onCommit(change(key, amount));
          }}
        />
      ))}
    </div>
  );
}

// --- wheels -----------------------------------------------------------------------------------

function WheelsEditor({ value, onPreview, onCommit }: AdvancedProps): ReactElement {
  const wheels = value.wheels ?? FLAT_WHEELS;
  return (
    <div className="flex justify-between gap-2">
      {(
        [
          ['lift', 'Lift'],
          ['gamma', 'Gamma'],
          ['gain', 'Gain'],
        ] as const
      ).map(([key, label]) => {
        const at = (wheel: Wheel): ColourParams => ({
          ...value,
          wheels: { ...wheels, [key]: wheel },
        });
        return (
          <WheelPad
            key={key}
            label={label}
            wheel={wheels[key]}
            onPreview={(wheel) => {
              onPreview(at(wheel));
            }}
            onCommit={(wheel) => {
              onCommit(at(wheel));
            }}
          />
        );
      })}
    </div>
  );
}

const PAD = 60;

function WheelPad({
  label,
  wheel,
  onPreview,
  onCommit,
}: {
  readonly label: string;
  readonly wheel: Wheel;
  readonly onPreview: (wheel: Wheel) => void;
  readonly onCommit: (wheel: Wheel) => void;
}): ReactElement {
  const radians = (wheel.hue * Math.PI) / 180;
  const dotX = PAD / 2 + Math.cos(radians) * wheel.amount * (PAD / 2 - 4);
  const dotY = PAD / 2 - Math.sin(radians) * wheel.amount * (PAD / 2 - 4);
  const fromPointer = (element: HTMLElement, x: number, y: number): Wheel => {
    const box = element.getBoundingClientRect();
    const dx = x - (box.left + box.width / 2);
    const dy = box.top + box.height / 2 - y;
    const amount = Math.min(1, Math.hypot(dx, dy) / (box.width / 2 - 4));
    const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
    return { ...wheel, hue: Math.round(hue), amount: Number(amount.toFixed(3)) };
  };
  return (
    <div className="flex flex-col items-center gap-1">
      <div
        role="slider"
        aria-label={`${label} wheel`}
        aria-valuetext={`${String(Math.round(wheel.amount * 100))}% towards ${String(Math.round(wheel.hue))}°`}
        tabIndex={0}
        className="relative cursor-crosshair touch-none rounded-full"
        style={{
          width: PAD,
          height: PAD,
          background:
            'radial-gradient(circle, #555 0%, transparent 70%), conic-gradient(from 90deg, #f44, #f4f, #44f, #4ff, #4f4, #ff4, #f44)',
        }}
        onPointerDown={(event) => {
          const element = event.currentTarget;
          element.setPointerCapture(event.pointerId);
          let latest = fromPointer(element, event.clientX, event.clientY);
          onPreview(latest);
          const move = (moved: globalThis.PointerEvent): void => {
            latest = fromPointer(element, moved.clientX, moved.clientY);
            onPreview(latest);
          };
          const up = (): void => {
            element.removeEventListener('pointermove', move);
            element.removeEventListener('pointerup', up);
            onCommit(latest);
          };
          element.addEventListener('pointermove', move);
          element.addEventListener('pointerup', up);
        }}
        onDoubleClick={() => {
          onCommit({ ...wheel, hue: 0, amount: 0 });
        }}
      >
        <span
          className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-black bg-white"
          style={{ left: dotX, top: dotY }}
        />
      </div>
      <span className="text-[10px] text-neutral-400">{label}</span>
      <Range
        key={String(wheel.luma)}
        label=""
        ariaLabel={`${label} brightness`}
        min={-1}
        max={1}
        step={0.02}
        value={wheel.luma}
        compact
        onPreview={(luma) => {
          onPreview({ ...wheel, luma });
        }}
        onCommit={(luma) => {
          onCommit({ ...wheel, luma });
        }}
      />
    </div>
  );
}

function Range({
  label,
  ariaLabel,
  min,
  max,
  step = 1,
  value,
  compact = false,
  onPreview,
  onCommit,
}: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly value: number;
  readonly compact?: boolean;
  readonly onPreview: (value: number) => void;
  readonly onCommit: (value: number) => void;
}): ReactElement {
  const [current, setCurrent] = useState(value);
  const commit = (): void => {
    if (current !== value) {
      onCommit(current);
    }
  };
  return (
    <label
      className={`flex items-center gap-2 text-xs text-neutral-400 ${compact ? 'w-16' : 'py-0.5'}`}
    >
      {compact ? null : <span className="w-16">{label}</span>}
      <input
        type="range"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={current}
        className="min-w-0 flex-1 accent-sky-500"
        onChange={(event) => {
          const next = Number(event.target.value);
          setCurrent(next);
          onPreview(next);
        }}
        onDoubleClick={() => {
          setCurrent(0);
          onCommit(0);
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      {compact ? null : (
        <span className="w-8 text-right font-mono text-neutral-200">{current}</span>
      )}
    </label>
  );
}
