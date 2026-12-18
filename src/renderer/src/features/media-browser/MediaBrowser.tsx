import { FootageMoments } from './FootageMoments';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent, MouseEvent, ReactElement } from 'react';

import { EmptyState } from '../../components/Panel';
import {
  formatCodec,
  formatDate,
  formatDuration,
  formatFrameRate,
  formatResolution,
  formatBytes,
} from '../../lib/format';
import { isTypingTarget, useElementWidth } from '../../lib/hooks';
import { applyEdit, checkMissingMedia, importMedia, removeMedia } from '../../state/actions';
import { setSelection, setViewerMedia, updateBrowser, useAppState } from '../../state/store';
import { LIST_ROW_HEIGHT, TILE_MIN_WIDTH } from './constants';
import {
  dayLabel,
  folders,
  recordingDays,
  importsAsReference,
  usage,
  nextSelection,
  scopeToValue,
  SORT_KEYS,
  valueToScope,
  visibleMedia,
} from './filter';
import type { SortKey } from './filter';
import { endMediaDrag, startMediaDrag } from './drag';
import { MediaTile } from './MediaTile';
import { mediaMenu } from './media-menu';
import { runMediaMenuAction } from './media-menu-actions';
import { RenameDialog } from './RenameDialog';
import { showMenu } from '../../lib/context-menu';
import { mediaName } from '../../../../shared/model/media';
import type { MediaItem } from '../../../../shared/model/media';

const SORT_LABELS: Readonly<Record<SortKey, string>> = {
  recorded: 'Date recorded',
  name: 'Name',
  duration: 'Duration',
  imported: 'Date imported',
  size: 'File size',
};

function basename(folder: string): string {
  return (
    folder
      .split('/')
      .filter((part) => part.length > 0)
      .pop() ?? folder
  );
}

export function MediaBrowser(): ReactElement {
  const library = useAppState((state) => state.library);
  const browser = useAppState((state) => state.browser);
  const selection = useAppState((state) => state.selection);

  const items = useMemo(
    () => visibleMedia(library.media, library.collections, browser),
    [library, browser],
  );
  const visibleIds = useMemo(() => items.map((item) => item.id), [items]);
  const selected = useMemo(() => new Set(selection), [selection]);
  const sequences = useAppState((state) => state.timeline.sequences);
  const uses = useMemo(() => usage(sequences), [sequences]);
  /** Dragging a selected item drags the whole selection (to the timeline). */
  const references = useMemo(
    () => new Set(library.media.filter((item) => item.role === 'reference').map((item) => item.id)),
    [library.media],
  );
  /** References can't go on a timeline, so they can't be dragged there either. */
  const dragProps = (id: string): DragProps => ({
    draggable: !references.has(id),
    onDragStart: (event) => {
      if (references.has(id)) {
        event.preventDefault();
        return;
      }
      const ids = selected.has(id) ? selection : [id];
      startMediaDrag(
        event.dataTransfer,
        ids.filter((candidate) => !references.has(candidate)),
      );
    },
    onDragEnd: endMediaDrag,
  });
  const missingCount = library.media.filter((item) => item.status === 'missing').length;
  const referenceCount = library.media.filter((item) => item.role === 'reference').length;
  const footageCount = library.media.length - referenceCount;
  const asReference = importsAsReference(browser.scope);

  const select = (id: string, event: MouseEvent): void => {
    setSelection(
      nextSelection(selection, visibleIds, id, { toggle: event.metaKey, range: event.shiftKey }),
    );
  };
  const open = (id: string): void => {
    setSelection([id]);
    setViewerMedia(id);
  };
  const [renaming, setRenaming] = useState<MediaItem | null>(null);
  const hasSequence = useAppState((state) => state.timeline.sequences.length > 0);
  /** Right-click: acts on the selection when the item is part of it, else on the item alone. */
  const menu = (id: string): void => {
    const targets = selection.includes(id) ? selection : [id];
    if (!selection.includes(id)) {
      setSelection([id]);
    }
    const chosen = targets.flatMap((target) => {
      const found = library.media.find((candidate) => candidate.id === target);
      return found === undefined ? [] : [found];
    });
    void showMenu(mediaMenu(chosen, { hasSequence })).then((action) => {
      if (action !== null) {
        runMediaMenuAction(action, chosen, setRenaming);
      }
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isTypingTarget(event.target)) {
      return;
    }
    if (event.key === 'a' && event.metaKey) {
      event.preventDefault();
      setSelection(visibleIds);
    } else if (event.key === 'Enter' && selection.length > 0) {
      const first = selection[0];
      if (first !== undefined) {
        open(first);
      }
    } else if ((event.key === 'Backspace' || event.key === 'Delete') && selection.length > 0) {
      event.preventDefault();
      void removeMedia(selection);
    } else if (event.key === 'f' && !event.metaKey && selection.length > 0) {
      const allFavourite = selection.every(
        (id) => library.media.find((item) => item.id === id)?.favourite === true,
      );
      void applyEdit({
        type: 'media.setFavourite',
        changes: selection.map((mediaId) => ({ mediaId, favourite: !allFavourite })),
      });
    } else if (event.key === 'Escape') {
      setSelection([]);
    }
  };

  return (
    <div className="flex h-full flex-col" onKeyDown={onKeyDown}>
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-neutral-800 p-2">
        <div className="flex gap-1.5">
          <button
            type="button"
            className="rounded bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-900 hover:bg-white"
            title={asReference ? 'Import reference reels (read-only)' : 'Import media'}
            onClick={() => void importMedia('files', asReference ? 'reference' : 'footage')}
          >
            {asReference ? 'Import reference…' : 'Import…'}
          </button>
          <button
            type="button"
            className="rounded border border-neutral-700 px-2 py-1 text-xs hover:bg-neutral-800"
            onClick={() => void importMedia('folder', asReference ? 'reference' : 'footage')}
          >
            Folder…
          </button>
          <input
            type="search"
            aria-label="Search media"
            placeholder="Search names, tags, or what’s in shots…"
            value={browser.search}
            className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-xs outline-none focus:border-sky-600"
            onChange={(event) => {
              updateBrowser({ search: event.target.value });
            }}
          />
        </div>
        <div className="flex gap-1.5">
          <select
            aria-label="Show"
            value={scopeToValue(browser.scope)}
            className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1 py-1 text-xs"
            onChange={(event) => {
              updateBrowser({ scope: valueToScope(event.target.value) });
            }}
          >
            <option value="all">All media ({footageCount})</option>
            <option value="favourites">Favourites</option>
            <option value="video">Video</option>
            <option value="audio">Audio</option>
            <option value="images">Images</option>
            <option value="missing">Missing ({missingCount})</option>
            <option value="references">References ({referenceCount})</option>
            {library.collections.length > 0 ? (
              <optgroup label="Collections">
                {library.collections.map((collection) => (
                  <option key={collection.id} value={`collection:${collection.id}`}>
                    {collection.name} ({collection.mediaIds.length})
                  </option>
                ))}
              </optgroup>
            ) : null}
            {recordingDays(library.media).length > 0 ? (
              <optgroup label="Recorded on">
                {recordingDays(library.media).map(({ day, count }) => (
                  <option key={day} value={`day:${day}`}>
                    {dayLabel(day)} ({count})
                  </option>
                ))}
              </optgroup>
            ) : null}
            {library.media.length > 0 ? (
              <optgroup label="Folders">
                {folders(library.media).map((folder) => (
                  <option key={folder} value={`folder:${folder}`} title={folder}>
                    {basename(folder)}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
          <select
            aria-label="Sort by"
            value={browser.sort}
            className="rounded border border-neutral-700 bg-neutral-950 px-1 py-1 text-xs"
            onChange={(event) => {
              const key = SORT_KEYS.find((candidate) => candidate === event.target.value);
              if (key !== undefined) {
                updateBrowser({ sort: key });
              }
            }}
          >
            {SORT_KEYS.map((key) => (
              <option key={key} value={key}>
                {SORT_LABELS[key]}
              </option>
            ))}
          </select>
          <button
            type="button"
            title={browser.descending ? 'Descending' : 'Ascending'}
            aria-label="Toggle sort direction"
            className="rounded border border-neutral-700 px-1.5 text-xs hover:bg-neutral-800"
            onClick={() => {
              updateBrowser({ descending: !browser.descending });
            }}
          >
            {browser.descending ? '↓' : '↑'}
          </button>
          <button
            type="button"
            aria-label={browser.view === 'grid' ? 'Show as list' : 'Show as grid'}
            className="rounded border border-neutral-700 px-1.5 text-xs hover:bg-neutral-800"
            onClick={() => {
              updateBrowser({ view: browser.view === 'grid' ? 'list' : 'grid' });
            }}
          >
            {browser.view === 'grid' ? '☰' : '▦'}
          </button>
        </div>
      </div>

      {browser.scope.kind === 'missing' ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-neutral-800 px-2 py-1.5 text-xs text-neutral-400">
          <span className="flex-1">
            Moved a drive or folder back? Check again, or relink from the Inspector.
          </span>
          <button
            type="button"
            className="rounded border border-neutral-700 px-2 py-0.5 hover:bg-neutral-800"
            onClick={() => void checkMissingMedia()}
          >
            Check again
          </button>
        </div>
      ) : null}

      {asReference ? null : <FootageMoments search={browser.search} media={library.media} />}

      {items.length === 0 ? (
        asReference ? (
          <EmptyState
            title="No references yet"
            detail="Import a reel you saved (⌥⌘I) to measure its cuts, pacing and look. References are read-only and never go on a timeline."
          />
        ) : library.media.length === 0 ? (
          <EmptyState
            title="No media imported yet"
            detail="Import files (⌘I) or a whole folder (⇧⌘I). Originals are never copied or changed."
          />
        ) : (
          <EmptyState title="No matching media" detail="Try a different search or filter." />
        )
      ) : browser.view === 'grid' ? (
        <MediaGrid
          items={items}
          selected={selected}
          onSelect={select}
          onOpen={open}
          onMenu={menu}
          dragProps={dragProps}
          uses={uses}
        />
      ) : (
        <MediaList
          items={items}
          selected={selected}
          onSelect={select}
          onOpen={open}
          onMenu={menu}
          dragProps={dragProps}
          uses={uses}
        />
      )}
      {renaming === null ? null : (
        <RenameDialog
          item={renaming}
          onClose={() => {
            setRenaming(null);
          }}
        />
      )}
    </div>
  );
}

interface DragProps {
  readonly draggable: boolean;
  readonly onDragStart: (event: DragEvent) => void;
  readonly onDragEnd: () => void;
}

interface ViewProps {
  readonly dragProps: (id: string) => DragProps;
  /** Sequence names using each item. */
  readonly uses: ReadonlyMap<string, readonly string[]>;
  readonly items: readonly MediaItem[];
  readonly selected: ReadonlySet<string>;
  readonly onSelect: (id: string, event: MouseEvent) => void;
  readonly onOpen: (id: string) => void;
  readonly onMenu: (id: string) => void;
}

function MediaGrid({
  items,
  selected,
  onSelect,
  onOpen,
  onMenu,
  dragProps,
  uses,
}: ViewProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(scrollRef);
  const columns = Math.max(1, Math.floor((width - 8) / TILE_MIN_WIDTH));
  const tileWidth = Math.floor((width - 8) / columns);
  const rowHeight = Math.round((tileWidth * 9) / 16) + 24;
  const rows = Math.ceil(items.length / columns);

  // eslint-disable-next-line react-hooks/incompatible-library -- advisory for the React Compiler, which this app doesn't use
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 3,
  });

  // Row height depends on the panel width; cached row sizes must be dropped when it changes,
  // otherwise rows keep their old offsets and overlap.
  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, rowHeight]);

  return (
    <div
      ref={scrollRef}
      role="listbox"
      aria-label="Media"
      aria-multiselectable
      tabIndex={0}
      className="min-h-0 flex-1 overflow-auto p-1 outline-none"
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {width === 0
          ? null
          : virtualizer.getVirtualItems().map((row) => (
              <div
                key={row.key}
                className="absolute left-0 flex w-full"
                style={{ height: rowHeight, transform: `translateY(${String(row.start)}px)` }}
              >
                {items.slice(row.index * columns, row.index * columns + columns).map((item) => (
                  <MediaTile
                    key={item.id}
                    item={item}
                    usedIn={uses.get(item.id)?.length ?? 0}
                    width={tileWidth}
                    selected={selected.has(item.id)}
                    onSelect={(event) => {
                      onSelect(item.id, event);
                    }}
                    onOpen={() => {
                      onOpen(item.id);
                    }}
                    onMenu={() => {
                      onMenu(item.id);
                    }}
                    dragProps={dragProps(item.id)}
                  />
                ))}
              </div>
            ))}
      </div>
    </div>
  );
}

const LIST_COLUMNS = 'grid-cols-[minmax(8rem,1fr)_3.5rem_5.5rem_3rem_5.5rem_4rem_3rem_8rem]';

function MediaList({
  items,
  selected,
  onSelect,
  onOpen,
  onMenu,
  dragProps,
  uses,
}: ViewProps): ReactElement {
  const scrollRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- advisory for the React Compiler, which this app doesn't use
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LIST_ROW_HEIGHT,
    overscan: 10,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-auto">
      <div
        className={`grid ${LIST_COLUMNS} shrink-0 gap-2 border-b border-neutral-800 px-2 py-1 text-[10px] font-semibold tracking-wide text-neutral-500 uppercase`}
        style={{ minWidth: 600 }}
      >
        <span>Name</span>
        <span>Length</span>
        <span>Resolution</span>
        <span>FPS</span>
        <span>Codec</span>
        <span>Size</span>
        <span title="Sequences using it">Used</span>
        <span>Recorded</span>
      </div>
      <div
        ref={scrollRef}
        role="listbox"
        aria-label="Media"
        aria-multiselectable
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto outline-none"
        style={{ minWidth: 560 }}
      >
        <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((row) => {
            const item = items[row.index];
            if (item === undefined) {
              return null;
            }
            return (
              <div
                key={item.id}
                role="option"
                aria-selected={selected.has(item.id)}
                aria-label={mediaName(item)}
                className={`absolute left-0 grid w-full ${LIST_COLUMNS} items-center gap-2 px-2 text-xs ${
                  selected.has(item.id) ? 'bg-sky-900/60' : 'hover:bg-neutral-800/60'
                } ${item.status === 'missing' ? 'text-red-400' : 'text-neutral-300'}`}
                style={{ height: LIST_ROW_HEIGHT, transform: `translateY(${String(row.start)}px)` }}
                onClick={(event) => {
                  onSelect(item.id, event);
                }}
                onDoubleClick={() => {
                  onOpen(item.id);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onMenu(item.id);
                }}
                {...dragProps(item.id)}
              >
                <span className="truncate" title={item.path}>
                  {item.favourite ? <span className="mr-1 text-amber-400">★</span> : null}
                  {mediaName(item)}
                </span>
                <span className="font-mono tabular-nums">
                  {formatDuration(item.info.durationUs)}
                </span>
                <span className="tabular-nums">{formatResolution(item)}</span>
                <span className="tabular-nums">
                  {item.info.video === null ? '—' : formatFrameRate(item.info.video.frameRate)}
                </span>
                <span className="truncate">{formatCodec(item)}</span>
                <span className="tabular-nums">{formatBytes(item.sizeBytes)}</span>
                <span
                  className="tabular-nums"
                  title={(uses.get(item.id) ?? ['Not used in any sequence']).join(', ')}
                >
                  {uses.get(item.id)?.length ?? '—'}
                </span>
                <span className="truncate">{formatDate(item.recordedAt)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
