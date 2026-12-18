import { useState } from 'react';
import type { CSSProperties, DragEvent, MouseEvent, ReactElement } from 'react';

import { mediaUrl } from '../../../../shared/media-urls';
import { displaySize, FILMSTRIP_FRAMES, mediaName } from '../../../../shared/model/media';
import type { MediaItem } from '../../../../shared/model/media';
import { formatDuration } from '../../lib/format';

interface MediaTileProps {
  readonly item: MediaItem;
  readonly selected: boolean;
  readonly width: number;
  readonly onSelect: (event: MouseEvent) => void;
  readonly onOpen: () => void;
  readonly onMenu: () => void;
  /** How many sequences use this item. */
  readonly usedIn: number;
  readonly dragProps: {
    readonly draggable: boolean;
    readonly onDragStart: (event: DragEvent) => void;
    readonly onDragEnd: () => void;
  };
}

function aspectOf(size: { readonly width: number; readonly height: number }): number {
  return size.width / size.height;
}

/** Shows one frame of the filmstrip sprite, letterboxed to the tile like the thumbnail. */
function filmstripStyle(
  url: string,
  frameIndex: number,
  box: { readonly width: number; readonly height: number },
  aspect: number,
): CSSProperties {
  const fits = aspect > box.width / box.height;
  const frameWidth = fits ? box.width : box.height * aspect;
  const frameHeight = fits ? box.width / aspect : box.height;
  return {
    backgroundImage: `url("${url}")`,
    backgroundSize: `${String(frameWidth * FILMSTRIP_FRAMES)}px ${String(frameHeight)}px`,
    backgroundPosition: `${String((box.width - frameWidth) / 2 - frameIndex * frameWidth)}px ${String((box.height - frameHeight) / 2)}px`,
  };
}

export function MediaTile({
  item,
  selected,
  width,
  onSelect,
  onOpen,
  onMenu,
  dragProps,
  usedIn,
}: MediaTileProps): ReactElement {
  const [hoverFraction, setHoverFraction] = useState<number | null>(null);
  const thumbnail = item.derived.thumbnail;
  const filmstrip = item.derived.filmstrip;
  const height = Math.round((width * 9) / 16);
  const frameBox = { width: width - 8, height: height - 8 };

  // Hover-scrub: show the filmstrip frame under the pointer.
  const showFilmstrip = hoverFraction !== null && filmstrip?.status === 'ready';
  const frameIndex = Math.min(
    FILMSTRIP_FRAMES - 1,
    Math.floor((hoverFraction ?? 0) * FILMSTRIP_FRAMES),
  );

  return (
    <div
      role="option"
      aria-selected={selected}
      aria-label={mediaName(item)}
      data-testid="media-tile"
      className={`group cursor-default rounded-md p-1 ${selected ? 'bg-sky-900/60 ring-1 ring-sky-500' : 'hover:bg-neutral-800/60'}`}
      style={{ width }}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu();
      }}
      {...dragProps}
      onMouseMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        setHoverFraction(Math.min(0.999, Math.max(0, (event.clientX - rect.left) / rect.width)));
      }}
      onMouseLeave={() => {
        setHoverFraction(null);
      }}
    >
      <div
        className="relative overflow-hidden rounded bg-neutral-950"
        style={{ height: frameBox.height }}
      >
        {showFilmstrip ? (
          <div
            className="h-full w-full bg-no-repeat"
            style={filmstripStyle(
              mediaUrl('filmstrip', item.id, filmstrip.version),
              frameIndex,
              frameBox,
              item.info.video === null ? 16 / 9 : aspectOf(displaySize(item.info.video)),
            )}
          />
        ) : thumbnail?.status === 'ready' ? (
          <img
            src={mediaUrl('thumbnail', item.id, thumbnail.version)}
            alt=""
            draggable={false}
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-neutral-600">
            {item.kind === 'audio'
              ? '♪ Audio'
              : thumbnail?.status === 'failed'
                ? 'No preview'
                : 'Preparing…'}
          </div>
        )}
        {item.status === 'missing' ? (
          <span className="absolute top-1 left-1 rounded bg-red-700 px-1 text-[10px] font-semibold text-white">
            MISSING
          </span>
        ) : null}
        {item.role === 'reference' ? (
          <span
            className="absolute top-1 left-1 rounded bg-violet-600/90 px-1 text-[10px] font-semibold text-white"
            title="Reference: view and compare only — can't be placed on a timeline"
          >
            REF
          </span>
        ) : null}
        {item.favourite ? (
          <span className="absolute top-1 right-1 text-xs text-amber-400" aria-label="Favourite">
            ★
          </span>
        ) : null}
        <span className="absolute bottom-1 left-1 flex gap-1">
          {item.derived.proxy?.status === 'ready' ? (
            <span className="rounded bg-black/70 px-1 text-[10px] text-neutral-300">PROXY</span>
          ) : null}
          {usedIn > 0 ? (
            <span
              className="rounded bg-emerald-700/90 px-1 text-[10px] text-white"
              title={`Used in ${String(usedIn)} sequence${usedIn === 1 ? '' : 's'}`}
              data-testid="used-badge"
            >
              USED {usedIn > 1 ? `×${String(usedIn)}` : ''}
            </span>
          ) : null}
        </span>
        <span className="absolute right-1 bottom-1 rounded bg-black/70 px-1 font-mono text-[10px] text-neutral-200 tabular-nums">
          {item.kind === 'image' ? 'STILL' : formatDuration(item.info.durationUs)}
        </span>
      </div>
      <p className="mt-1 truncate px-0.5 text-xs text-neutral-300" title={item.path}>
        {mediaName(item)}
      </p>
    </div>
  );
}
