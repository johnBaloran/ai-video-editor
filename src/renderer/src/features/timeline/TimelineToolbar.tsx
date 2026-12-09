import type { ReactElement, ReactNode } from 'react';

interface TimelineToolbarProps {
  readonly timecode: string;
  readonly canSplit: boolean;
  readonly hasSelection: boolean;
  readonly snapping: boolean;
  readonly onSplit: () => void;
  readonly onDelete: (ripple: boolean) => void;
  readonly onToggleSnapping: () => void;
  readonly onZoom: (factor: number) => void;
  readonly onFit: () => void;
  readonly onAddTrack: (kind: 'video' | 'audio') => void;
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

export function TimelineToolbar(props: TimelineToolbarProps): ReactElement {
  return (
    <div className="flex h-8 shrink-0 items-center gap-1 border-b border-neutral-800 px-2">
      <span data-testid="timeline-timecode" className="mr-2 font-mono text-xs text-neutral-200">
        {props.timecode}
      </span>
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
    </div>
  );
}
