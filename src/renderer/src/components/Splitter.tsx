import { useRef } from 'react';
import type { KeyboardEvent, PointerEvent, ReactElement } from 'react';

interface SplitterProps {
  /** 'vertical' = a vertical bar dragged left/right; 'horizontal' = dragged up/down. */
  readonly orientation: 'vertical' | 'horizontal';
  readonly label: string;
  /** Called with the pointer movement in pixels since the last call. */
  readonly onResize: (delta: number) => void;
}

const KEYBOARD_STEP = 16;

export function Splitter({ orientation, label, onResize }: SplitterProps): ReactElement {
  const last = useRef<number | null>(null);
  const vertical = orientation === 'vertical';

  const position = (event: PointerEvent): number => (vertical ? event.clientX : event.clientY);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId);
    last.current = position(event);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (last.current === null) {
      return;
    }
    const current = position(event);
    onResize(current - last.current);
    last.current = current;
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    if (last.current !== null) {
      event.currentTarget.releasePointerCapture(event.pointerId);
      last.current = null;
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const decrease = vertical ? 'ArrowLeft' : 'ArrowUp';
    const increase = vertical ? 'ArrowRight' : 'ArrowDown';
    if (event.key === decrease || event.key === increase) {
      event.preventDefault();
      onResize(event.key === increase ? KEYBOARD_STEP : -KEYBOARD_STEP);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-label={label}
      tabIndex={0}
      className={`shrink-0 bg-neutral-800 transition-colors hover:bg-sky-600 focus-visible:bg-sky-600 focus-visible:outline-none ${
        vertical
          ? 'w-px cursor-col-resize px-[2px] bg-clip-content'
          : 'h-px cursor-row-resize py-[2px] bg-clip-content'
      }`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    />
  );
}
