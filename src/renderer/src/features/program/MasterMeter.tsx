import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

/** Bottom of the meter scale, dBFS. */
const FLOOR_DB = -60;

interface MasterMeterProps {
  readonly playing: boolean;
  readonly read: () => { readonly peakDb: number; readonly clipped: boolean };
  readonly onReset: () => void;
}

/** The mix's peak level while playing, with a warning that stays once it clips. */
export function MasterMeter({ playing, read, onReset }: MasterMeterProps): ReactElement {
  const [peakDb, setPeakDb] = useState(-Infinity);
  const [clipped, setClipped] = useState(false);
  useEffect(() => {
    if (!playing) {
      return;
    }
    let frame = 0;
    let held = -Infinity;
    const update = (): void => {
      const reading = read();
      // Peak hold with a gentle fall, so the meter is readable.
      held = Math.max(reading.peakDb, held - 0.6);
      setPeakDb(held);
      setClipped(reading.clipped);
      frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [playing, read]);
  // Nothing plays while paused: show silence rather than the last reading.
  const shown = playing ? peakDb : -Infinity;
  const fraction = Number.isFinite(shown)
    ? Math.min(1, Math.max(0, (shown - FLOOR_DB) / -FLOOR_DB))
    : 0;
  const colour = shown > -6 ? 'bg-amber-400' : 'bg-emerald-500';
  return (
    <div className="ml-auto flex items-center gap-2" aria-label="Master level">
      <div className="h-2 w-28 overflow-hidden rounded-sm bg-neutral-800">
        <div
          data-testid="master-meter"
          className={`h-full ${colour}`}
          style={{ width: `${String(Math.round(fraction * 100))}%` }}
        />
      </div>
      <span className="w-14 text-right font-mono text-[10px] text-neutral-400 tabular-nums">
        {Number.isFinite(shown) ? `${shown.toFixed(1)} dB` : '−∞ dB'}
      </span>
      {clipped ? (
        <button
          type="button"
          className="rounded bg-red-700 px-1.5 text-[10px] font-semibold text-white"
          title="The mix reached full scale and will distort — lower the loudest clips. Click to reset."
          onClick={() => {
            setClipped(false);
            onReset();
          }}
        >
          CLIP
        </button>
      ) : null}
    </div>
  );
}
