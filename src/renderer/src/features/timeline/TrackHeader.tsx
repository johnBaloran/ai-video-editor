import type { MouseEvent, ReactElement } from 'react';

import type { Track } from '../../../../shared/model/timeline';

interface TrackHeaderProps {
  readonly track: Track;
  readonly height: number;
  readonly onUpdate: (changes: { locked?: boolean; hidden?: boolean; muted?: boolean }) => void;
  readonly onRemove: () => void;
  /** Heard on its own while previewing (audio tracks). */
  readonly soloed: boolean;
  readonly onSolo: () => void;
  readonly onContextMenu: (event: MouseEvent) => void;
}

function Toggle({
  label,
  active,
  text,
  onClick,
}: {
  readonly label: string;
  readonly active: boolean;
  readonly text: string;
  readonly onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`h-5 w-5 rounded text-[11px] leading-5 ${active ? 'bg-amber-400/90 text-neutral-950' : 'text-neutral-400 hover:bg-neutral-700'}`}
      onClick={onClick}
    >
      {text}
    </button>
  );
}

export function TrackHeader({
  track,
  height,
  onUpdate,
  onRemove,
  soloed,
  onSolo,
  onContextMenu,
}: TrackHeaderProps): ReactElement {
  return (
    <div
      role="group"
      aria-label={`Track ${track.name}`}
      className="flex items-center gap-1 border-b border-neutral-800 bg-neutral-900 px-2"
      style={{ height }}
      onContextMenu={onContextMenu}
    >
      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-neutral-300">
        {track.name}
      </span>
      <Toggle
        label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
        active={track.locked}
        text="L"
        onClick={() => {
          onUpdate({ locked: !track.locked });
        }}
      />
      {track.kind === 'video' ? (
        <Toggle
          label={track.hidden ? `Show ${track.name}` : `Hide ${track.name}`}
          active={track.hidden}
          text="H"
          onClick={() => {
            onUpdate({ hidden: !track.hidden });
          }}
        />
      ) : (
        <Toggle
          label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
          active={track.muted}
          text="M"
          onClick={() => {
            onUpdate({ muted: !track.muted });
          }}
        />
      )}
      {track.kind === 'audio' ? (
        <Toggle
          label={soloed ? `Unsolo ${track.name}` : `Solo ${track.name} (preview only)`}
          active={soloed}
          text="S"
          onClick={onSolo}
        />
      ) : null}
      <button
        type="button"
        aria-label={`Remove ${track.name}`}
        title={`Remove ${track.name}`}
        className="h-5 w-5 rounded text-xs text-neutral-500 hover:bg-neutral-700 hover:text-neutral-200"
        onClick={onRemove}
      >
        ×
      </button>
    </div>
  );
}
