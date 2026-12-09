import type { PointerEvent, ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { Rational } from '../../../../shared/time';
import { formatTimecode } from '../../../../shared/time';
import { RULER_HEIGHT, rulerStep } from './geometry';

interface TimelineRulerProps {
  readonly width: number;
  readonly pxPerFrame: number;
  readonly rate: Rational;
  /** Visible frame window (only these ticks are drawn). */
  readonly from: number;
  readonly to: number;
  readonly onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
}

/** Timecode ruler. Clicking or dragging on it moves the playhead. */
export function TimelineRuler({
  width,
  pxPerFrame,
  rate,
  from,
  to,
  onPointerDown,
}: TimelineRulerProps): ReactElement {
  const step = rulerStep(pxPerFrame, rate);
  const minor = step % 5 === 0 ? step / 5 : step % 2 === 0 ? step / 2 : step;
  const ticks: ReactElement[] = [];
  for (let frame = Math.floor(from / minor) * minor; frame <= to; frame += minor) {
    const major = frame % step === 0;
    ticks.push(
      <div
        key={frame}
        className={`absolute bottom-0 w-px ${major ? 'h-3 bg-neutral-400' : 'h-1.5 bg-neutral-600'}`}
        style={{ left: frame * pxPerFrame }}
      >
        {major ? (
          <span className="absolute bottom-3 left-1 font-mono text-[10px] whitespace-nowrap text-neutral-400">
            {formatTimecode(toFrames(frame), rate)}
          </span>
        ) : null}
      </div>,
    );
  }
  return (
    <div
      aria-label="Timeline ruler"
      data-testid="timeline-ruler"
      className="relative cursor-text border-b border-neutral-700 bg-neutral-900 select-none"
      style={{ width, height: RULER_HEIGHT }}
      onPointerDown={onPointerDown}
    >
      {ticks}
    </div>
  );
}
