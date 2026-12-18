import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';

import { SHORTCUTS } from './keymap';

interface TimelineToolbarProps {
  /** Shown first (the sequence switcher). */
  readonly leading: ReactNode;
  readonly timecode: string;
  readonly canSplit: boolean;
  readonly hasSelection: boolean;
  readonly snapping: boolean;
  readonly tool: 'select' | 'blade';
  readonly onTool: (tool: 'select' | 'blade') => void;
  readonly onSplit: () => void;
  readonly onDelete: (ripple: boolean) => void;
  readonly onToggleSnapping: () => void;
  readonly onZoom: (factor: number) => void;
  readonly onFit: () => void;
  readonly onAddTrack: (kind: 'video' | 'audio') => void;
  /** Recipe slots (range markers) exist with nothing on V1. */
  readonly hasEmptySlots: boolean;
  readonly onFillSlots: () => void;
}

function Tool({
  label,
  disabled = false,
  pressed,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      className={`h-6 rounded px-2 text-xs disabled:opacity-40 ${pressed === true ? 'bg-sky-700 text-white' : 'text-neutral-300 hover:bg-neutral-800'}`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function ShortcutList(): ReactElement {
  return (
    <div
      role="dialog"
      aria-label="Timeline shortcuts"
      className="absolute top-8 right-2 z-50 w-80 rounded-md border border-neutral-700 bg-neutral-900 p-3 shadow-xl"
    >
      <p className="mb-2 text-xs font-semibold text-neutral-300">
        Shortcuts (click the timeline or viewer first)
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {SHORTCUTS.map((shortcut) => (
          <div key={shortcut.keys} className="contents">
            <dt className="font-mono whitespace-nowrap text-neutral-200">{shortcut.keys}</dt>
            <dd className="text-neutral-400">{shortcut.action}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function TimelineToolbar(props: TimelineToolbarProps): ReactElement {
  const [showShortcuts, setShowShortcuts] = useState(false);
  return (
    <div className="relative flex h-8 shrink-0 items-center gap-1 border-b border-neutral-800 px-2">
      {props.leading}
      <span data-testid="timeline-timecode" className="mr-2 font-mono text-xs text-neutral-200">
        {props.timecode}
      </span>
      <Tool
        label="Select tool (V)"
        pressed={props.tool === 'select'}
        onClick={() => {
          props.onTool('select');
        }}
      >
        Select
      </Tool>
      <Tool
        label="Blade tool (B): click a clip to cut it there; ⌥-click cuts only that track"
        pressed={props.tool === 'blade'}
        onClick={() => {
          props.onTool('blade');
        }}
      >
        Blade
      </Tool>
      <span className="mx-1 h-4 w-px bg-neutral-700" />
      <Tool label="Split at playhead" disabled={!props.canSplit} onClick={props.onSplit}>
        Split
      </Tool>
      <Tool
        label="Delete selected clips"
        disabled={!props.hasSelection}
        onClick={() => {
          props.onDelete(false);
        }}
      >
        Delete
      </Tool>
      <Tool
        label="Ripple delete selected clips"
        disabled={!props.hasSelection}
        onClick={() => {
          props.onDelete(true);
        }}
      >
        Ripple delete
      </Tool>
      <Tool
        label="Fill empty slots with the selected clips (or favourites)"
        disabled={!props.hasEmptySlots}
        onClick={props.onFillSlots}
      >
        Fill slots
      </Tool>
      <span className="mx-1 h-4 w-px bg-neutral-700" />
      <Tool label="Snapping" pressed={props.snapping} onClick={props.onToggleSnapping}>
        Snap
      </Tool>
      <span className="mx-1 h-4 w-px bg-neutral-700" />
      <Tool
        label="Add video track"
        onClick={() => {
          props.onAddTrack('video');
        }}
      >
        + Video
      </Tool>
      <Tool
        label="Add audio track"
        onClick={() => {
          props.onAddTrack('audio');
        }}
      >
        + Audio
      </Tool>
      <span className="flex-1" />
      <Tool
        label="Zoom out"
        onClick={() => {
          props.onZoom(1 / 1.5);
        }}
      >
        −
      </Tool>
      <Tool
        label="Zoom in"
        onClick={() => {
          props.onZoom(1.5);
        }}
      >
        +
      </Tool>
      <Tool label="Zoom to fit" onClick={props.onFit}>
        Fit
      </Tool>
      <Tool
        label="Keyboard shortcuts"
        pressed={showShortcuts}
        onClick={() => {
          setShowShortcuts(!showShortcuts);
        }}
      >
        ?
      </Tool>
      {showShortcuts ? <ShortcutList /> : null}
    </div>
  );
}
