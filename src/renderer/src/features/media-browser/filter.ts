/** Pure search/filter/sort for the media browser (unit-tested in tests/unit/media-filter.test.ts). */
import type { Collection, MediaItem } from '../../../../shared/model/media';
import type { SequenceTimeline } from '../../../../shared/model/timeline';

export type BrowserScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'favourites' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'video' }
  | { readonly kind: 'audio' }
  | { readonly kind: 'images' }
  | { readonly kind: 'references' }
  | { readonly kind: 'collection'; readonly collectionId: string }
  | { readonly kind: 'folder'; readonly folder: string };

export const SORT_KEYS = ['recorded', 'name', 'duration', 'imported', 'size'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export interface BrowserState {
  readonly search: string;
  readonly scope: BrowserScope;
  readonly sort: SortKey;
  readonly descending: boolean;
  readonly view: 'grid' | 'list';
}

export const DEFAULT_BROWSER_STATE: BrowserState = {
  search: '',
  scope: { kind: 'all' },
  sort: 'recorded',
  descending: false,
  view: 'grid',
};

function inScope(
  item: MediaItem,
  scope: BrowserScope,
  collections: readonly Collection[],
): boolean {
  // References live only in their own scope: they aren't editing material.
  if (scope.kind === 'references' || item.role === 'reference') {
    return scope.kind === 'references' && item.role === 'reference';
  }
  switch (scope.kind) {
    case 'all':
      return true;
    case 'favourites':
      return item.favourite;
    case 'missing':
      return item.status === 'missing';
    case 'video':
      return item.kind === 'video';
    case 'audio':
      return item.kind === 'audio';
    case 'images':
      return item.kind === 'image';
    case 'collection':
      return (
        collections
          .find((collection) => collection.id === scope.collectionId)
          ?.mediaIds.includes(item.id) ?? false
      );
    case 'folder':
      return item.folder === scope.folder;
  }
}

/** Whether imports from the browser right now should come in as references. */
export function importsAsReference(scope: BrowserScope): boolean {
  return scope.kind === 'references';
}

/** Every whitespace-separated term must match the name, folder, tags or codecs. */
function matchesSearch(item: MediaItem, search: string): boolean {
  const terms = search
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
  if (terms.length === 0) {
    return true;
  }
  const haystack = [
    item.fileName,
    item.folder,
    ...item.tags,
    item.info.video?.codec ?? '',
    item.info.audio?.codec ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function compare(a: MediaItem, b: MediaItem, key: SortKey): number {
  switch (key) {
    case 'name':
      return a.fileName.localeCompare(b.fileName, undefined, { numeric: true });
    case 'duration':
      return a.info.durationUs - b.info.durationUs;
    case 'imported':
      return a.importedAt.localeCompare(b.importedAt);
    case 'size':
      return a.sizeBytes - b.sizeBytes;
    case 'recorded':
      return (a.recordedAt ?? a.importedAt).localeCompare(b.recordedAt ?? b.importedAt);
  }
}

export function visibleMedia(
  media: readonly MediaItem[],
  collections: readonly Collection[],
  browser: BrowserState,
): MediaItem[] {
  const direction = browser.descending ? -1 : 1;
  return media
    .filter(
      (item) => inScope(item, browser.scope, collections) && matchesSearch(item, browser.search),
    )
    .sort((a, b) => {
      const primary = direction * compare(a, b, browser.sort);
      return primary !== 0
        ? primary
        : a.fileName.localeCompare(b.fileName, undefined, { numeric: true });
    });
}

/** Distinct source folders, for folder navigation. */
export function folders(media: readonly MediaItem[]): string[] {
  return [...new Set(media.map((item) => item.folder))].sort((a, b) => a.localeCompare(b));
}

/**
 * Click selection semantics: plain click selects one; ⌘-click toggles; ⇧-click selects the range
 * from the last selected item within the visible order.
 */
export function nextSelection(
  current: readonly string[],
  visibleIds: readonly string[],
  clickedId: string,
  modifiers: { readonly toggle: boolean; readonly range: boolean },
): string[] {
  if (modifiers.range) {
    const anchor = current.at(-1);
    const from = anchor === undefined ? -1 : visibleIds.indexOf(anchor);
    const to = visibleIds.indexOf(clickedId);
    if (from >= 0 && to >= 0) {
      const [start, end] = from <= to ? [from, to] : [to, from];
      const range = visibleIds.slice(start, end + 1);
      return [...current.filter((id) => !range.includes(id)), ...range];
    }
  }
  if (modifiers.toggle) {
    return current.includes(clickedId)
      ? current.filter((id) => id !== clickedId)
      : [...current, clickedId];
  }
  return [clickedId];
}

export function scopeToValue(scope: BrowserScope): string {
  switch (scope.kind) {
    case 'collection':
      return `collection:${scope.collectionId}`;
    case 'folder':
      return `folder:${scope.folder}`;
    case 'all':
    case 'favourites':
    case 'missing':
    case 'video':
    case 'audio':
    case 'images':
    case 'references':
      return scope.kind;
  }
}

export function valueToScope(value: string): BrowserScope {
  if (value.startsWith('collection:')) {
    return { kind: 'collection', collectionId: value.slice('collection:'.length) };
  }
  if (value.startsWith('folder:')) {
    return { kind: 'folder', folder: value.slice('folder:'.length) };
  }
  switch (value) {
    case 'favourites':
    case 'missing':
    case 'video':
    case 'audio':
    case 'images':
    case 'references':
      return { kind: value };
    default:
      return { kind: 'all' };
  }
}

/** For each media item, the names of the sequences that use it (any clip, any track). */
export function usage(sequences: readonly SequenceTimeline[]): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const { sequence, clips } of sequences) {
    for (const mediaId of new Set(clips.map((clip) => clip.mediaId))) {
      used.set(mediaId, [...(used.get(mediaId) ?? []), sequence.name]);
    }
  }
  return used;
}
