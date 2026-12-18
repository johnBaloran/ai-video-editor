/** Carries out a media browser right-click menu choice. */
import type { MediaItem } from '../../../../shared/model/media';
import { applyEdit, removeMedia } from '../../state/actions';
import { call, setSelection, setViewerMedia } from '../../state/store';
import { placeMedia } from '../timeline/run-action';
import { analysable, transcribable } from './media-menu';
import type { MediaMenuAction } from './media-menu';

/** Carries out a menu choice on `items` (the clicked item, or the selection it's part of). */
export function runMediaMenuAction(
  action: MediaMenuAction,
  items: readonly MediaItem[],
  rename: (media: MediaItem) => void,
): void {
  const [first] = items;
  if (first === undefined) {
    return;
  }
  switch (action.type) {
    case 'place':
      placeMedia(items.filter((media) => media.role === 'footage' && media.status === 'online'));
      return;
    case 'open':
      setSelection([first.id]);
      setViewerMedia(first.id);
      return;
    case 'transcribe':
      void call('media:transcribe', { mediaIds: transcribable(items).map((media) => media.id) });
      return;
    case 'analyse':
      void call('media:analyseShots', { mediaIds: analysable(items).map((media) => media.id) });
      return;
    case 'language':
      void applyEdit({
        type: 'media.setLanguage',
        changes: transcribable(items).map((media) => ({
          mediaId: media.id,
          language: action.language,
        })),
      });
      return;
    case 'rename':
      rename(first);
      return;
    case 'reveal':
      void call('media:reveal', { mediaId: first.id });
      return;
    case 'remove':
      void removeMedia(items.map((media) => media.id));
      return;
  }
}
