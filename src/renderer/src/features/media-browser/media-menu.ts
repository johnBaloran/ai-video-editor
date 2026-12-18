/**
 * The media browser's right-click menu: what it offers for the clicked item (or every selected
 * item), as a pure list. media-menu-actions.ts carries a choice out with the same calls as the
 * Inspector's buttons and keys.
 */
import { isStill } from '../../../../shared/model/media';
import type { MediaItem } from '../../../../shared/model/media';
import { LANGUAGE_LABELS, TRANSCRIPTION_LANGUAGES } from '../../../../shared/transcription';
import type { TranscriptionLanguage } from '../../../../shared/transcription';
import { item, SEPARATOR } from '../../lib/menu-entries';
import type { MenuEntry } from '../../lib/menu-entries';

export type MediaMenuAction =
  | { readonly type: 'place' }
  | { readonly type: 'open' }
  | { readonly type: 'transcribe' }
  | { readonly type: 'analyse' }
  | { readonly type: 'language'; readonly language: TranscriptionLanguage }
  | { readonly type: 'rename' }
  | { readonly type: 'reveal' }
  | { readonly type: 'remove' };

/** Items with sound (what Transcribe works on). */
export function transcribable(items: readonly MediaItem[]): MediaItem[] {
  return items.filter((media) => media.info.audio !== null && media.status === 'online');
}

/** Video footage that isn't a still or a reference (what Analyse shots works on). */
export function analysable(items: readonly MediaItem[]): MediaItem[] {
  return items.filter(
    (media) =>
      media.role === 'footage' &&
      media.status === 'online' &&
      media.info.video !== null &&
      !isStill(media.info),
  );
}

function count(items: readonly unknown[], total: number): string {
  return total > 1 ? ` (${String(items.length)})` : '';
}

export interface MediaMenuContext {
  /** A sequence is open in the timeline. */
  readonly hasSequence: boolean;
}

export function mediaMenu(
  items: readonly MediaItem[],
  context: MediaMenuContext,
): MenuEntry<MediaMenuAction>[] {
  const [first] = items;
  if (first === undefined) {
    return [];
  }
  const many = items.length > 1;
  const placeable = items.filter((media) => media.role === 'footage' && media.status === 'online');
  const speaking = transcribable(items);
  const footage = analysable(items);
  const languages = new Set(speaking.map((media) => media.language));
  const shared = languages.size === 1 ? [...languages][0] : undefined;
  return [
    item(
      `Add to timeline at playhead${count(placeable, items.length)}`,
      { type: 'place' },
      {
        disabled: !context.hasSequence
          ? 'Open or create a sequence first'
          : placeable.length === 0
            ? first.role === 'reference'
              ? 'References are for comparing — they can’t go on the timeline'
              : 'The file is missing — relink it first'
            : null,
      },
    ),
    item('Open in Source viewer', { type: 'open' }, { shortcut: 'Enter' }),
    SEPARATOR,
    item(
      `Transcribe${count(speaking, items.length)}`,
      { type: 'transcribe' },
      {
        disabled: speaking.length === 0 ? (many ? 'None of these has sound' : 'No sound') : null,
      },
    ),
    item(
      `Analyse shots${count(footage, items.length)}`,
      { type: 'analyse' },
      {
        disabled:
          footage.length === 0
            ? first.role === 'reference' && !many
              ? 'References are analysed on import'
              : 'Only video footage has shots'
            : null,
      },
    ),
    speaking.length === 0
      ? item('Set language', { type: 'open' }, { disabled: 'No sound to transcribe' })
      : {
          kind: 'submenu',
          label: 'Set language',
          items: TRANSCRIPTION_LANGUAGES.map((language) =>
            item(
              LANGUAGE_LABELS[language],
              { type: 'language', language },
              { checked: shared === language },
            ),
          ),
        },
    SEPARATOR,
    item('Rename…', { type: 'rename' }, { disabled: many ? 'Rename one item at a time' : null }),
    item(
      'Show in Finder',
      { type: 'reveal' },
      {
        disabled: many
          ? 'Show one item at a time'
          : first.status === 'missing'
            ? 'The file is missing'
            : null,
      },
    ),
    item(
      `Remove from project${count(items, items.length)}`,
      { type: 'remove' },
      {
        shortcut: 'Backspace',
      },
    ),
  ];
}
