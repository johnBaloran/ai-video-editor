/**
 * Media being dragged from the browser. HTML drag data can't be read during dragover, so the ids
 * live here for the duration of the drag; the MIME type marks the drag as ours.
 */
export const MEDIA_DRAG_TYPE = 'application/x-ave-media';

let dragged: readonly string[] = [];

export function startMediaDrag(dataTransfer: DataTransfer, mediaIds: readonly string[]): void {
  dragged = mediaIds;
  dataTransfer.setData(MEDIA_DRAG_TYPE, mediaIds.join(','));
  dataTransfer.effectAllowed = 'copy';
}

export function draggedMedia(): readonly string[] {
  return dragged;
}

export function endMediaDrag(): void {
  dragged = [];
}

export function isMediaDrag(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes(MEDIA_DRAG_TYPE);
}
