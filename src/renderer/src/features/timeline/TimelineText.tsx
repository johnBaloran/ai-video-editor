import { useState } from 'react';
import type { PointerEvent, ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { TextItem } from '../../../../shared/model/timeline';
import { updateTimelineView } from '../../state/store';
import { sendTimelineCommand } from './run-action';

const EDGE = 6;

/** A text item on its lane: click to select, drag to move, drag an edge to trim. */
export function TimelineText({
  item,
  pxPerFrame,
  laneHeight,
  selected,
  locked,
}: {
  readonly item: TextItem;
  readonly pxPerFrame: number;
  readonly laneHeight: number;
  readonly selected: boolean;
  readonly locked: boolean;
}): ReactElement {
  const [preview, setPreview] = useState<{ start: number; duration: number } | null>(null);
  const start = preview?.start ?? item.start;
  const duration = preview?.duration ?? item.duration;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) {
      return;
    }
    event.stopPropagation();
    updateTimelineView({ selection: [item.id] });
    if (locked) {
      return;
    }
    const box = event.currentTarget.getBoundingClientRect();
    const offset = event.clientX - box.left;
    const part = offset < EDGE ? 'start' : offset > box.width - EDGE ? 'end' : 'body';
    const startX = event.clientX;
    let latest: { start: number; duration: number } | null = null;
    const onMove = (move: globalThis.PointerEvent): void => {
      const delta = Math.round((move.clientX - startX) / pxPerFrame);
      if (part === 'body') {
        latest = { start: Math.max(0, item.start + delta), duration: item.duration };
      } else if (part === 'start') {
        const next = Math.max(0, Math.min(item.start + item.duration - 1, item.start + delta));
        latest = { start: next, duration: item.start + item.duration - next };
      } else {
        latest = { start: item.start, duration: Math.max(1, item.duration + delta) };
      }
      setPreview(latest);
    };
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setPreview(null);
      if (latest !== null && (latest.start !== item.start || latest.duration !== item.duration)) {
        sendTimelineCommand({
          type: 'text.update',
          sequenceId: item.sequenceId,
          item: { ...item, start: toFrames(latest.start), duration: toFrames(latest.duration) },
        });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div
      role="button"
      aria-label={`Text ${item.content}`}
      aria-pressed={selected}
      data-testid="timeline-text"
      className={`absolute top-0.5 cursor-grab overflow-hidden rounded-sm border px-1 text-[10px] leading-[15px] text-violet-50 ${selected ? 'border-amber-300 bg-violet-700' : 'border-violet-500 bg-violet-800/90'} ${locked ? 'opacity-60' : ''}`}
      style={{
        left: start * pxPerFrame,
        width: Math.max(4, duration * pxPerFrame),
        height: laneHeight - 4,
      }}
      title={item.content}
      onPointerDown={onPointerDown}
    >
      T {item.content.split('\n')[0]}
    </div>
  );
}
