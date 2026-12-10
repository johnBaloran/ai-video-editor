import { useState } from 'react';
import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { CornerKey, SequenceTimeline, TextItem } from '../../../../shared/model/timeline';
import { cornersAt } from '../../../../shared/text/animation';
import type { Corners } from '../../../../shared/text/animation';
import { sendTimelineCommand } from '../timeline/run-action';

/**
 * Four handles over the viewer for the selected corner-pinned text. Dragging one sets a corner
 * keyframe at the playhead (added, or replacing one there); between keyframes the text moves.
 */
export function CornerPinHandles({
  sequence,
  item,
  playhead,
  bounds,
}: {
  readonly sequence: SequenceTimeline;
  readonly item: TextItem;
  readonly playhead: number;
  /** The canvas's size on screen (CSS pixels). */
  readonly bounds: { readonly width: number; readonly height: number };
}): ReactElement | null {
  const [dragging, setDragging] = useState<Corners | null>(null);
  const frame = playhead - item.start;
  const current = dragging ?? cornersAt(item, frame);
  if (current === null || frame < 0 || frame >= item.duration) {
    return null;
  }
  const aspect = sequence.sequence.width / sequence.sequence.height;
  const boxWidth = Math.min(bounds.width, bounds.height * aspect);
  const boxHeight = boxWidth / aspect;
  const left = (bounds.width - boxWidth) / 2;
  const top = (bounds.height - boxHeight) / 2;
  const names = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];

  const commit = (corners: Corners): void => {
    const keys: CornerKey[] = [
      ...(item.corners ?? []).filter((key) => key.frame !== frame),
      { frame: toFrames(frame), corners },
    ].sort((a, b) => a.frame - b.frame);
    sendTimelineCommand({
      type: 'text.update',
      sequenceId: item.sequenceId,
      item: { ...item, corners: keys },
    });
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      <svg className="absolute inset-0 h-full w-full">
        <polygon
          points={current
            .map((p) => `${String(left + p.x * boxWidth)},${String(top + p.y * boxHeight)}`)
            .join(' ')}
          fill="none"
          stroke="rgb(56 189 248)"
          strokeDasharray="4 3"
        />
      </svg>
      {current.map((point, index) => (
        <div
          key={index}
          role="slider"
          aria-label={`${names[index] ?? 'Corner'} corner`}
          aria-valuetext={`${point.x.toFixed(2)}, ${point.y.toFixed(2)}`}
          tabIndex={0}
          className="pointer-events-auto absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 cursor-move rounded-full border-2 border-white bg-sky-500"
          style={{ left: left + point.x * boxWidth, top: top + point.y * boxHeight }}
          onPointerDown={(event) => {
            event.stopPropagation();
            const startX = event.clientX;
            const startY = event.clientY;
            let latest = current;
            const move = (moved: globalThis.PointerEvent): void => {
              const dx = (moved.clientX - startX) / boxWidth;
              const dy = (moved.clientY - startY) / boxHeight;
              const clamp = (v: number): number => Math.min(2, Math.max(-1, v));
              const updated = current.map((p, i) =>
                i === index ? { x: clamp(p.x + dx), y: clamp(p.y + dy) } : p,
              );
              const [a, b, c, d] = updated;
              if (a !== undefined && b !== undefined && c !== undefined && d !== undefined) {
                latest = [a, b, c, d];
                setDragging(latest);
              }
            };
            const up = (): void => {
              window.removeEventListener('pointermove', move);
              window.removeEventListener('pointerup', up);
              setDragging(null);
              if (latest !== current) {
                commit(latest);
              }
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', up);
          }}
        />
      ))}
    </div>
  );
}
