import type { ReactElement } from 'react';

import type { MediaItem } from '../../../../shared/model/media';
import { LANGUAGE_LABELS, TRANSCRIPTION_LANGUAGES } from '../../../../shared/transcription';
import { applyEdit } from '../../state/actions';

/** What the clips are spoken in, for transcription (one clip, or several at once). Undoable. */
export function LanguagePicker({
  items,
}: {
  readonly items: readonly MediaItem[];
}): ReactElement | null {
  const speaking = items.filter((item) => item.info.audio !== null);
  if (speaking.length === 0) {
    return null;
  }
  const languages = new Set(speaking.map((item) => item.language));
  const shared = languages.size === 1 ? [...languages][0] : undefined;
  return (
    <label className="flex items-center gap-2 py-0.5 text-xs text-neutral-400">
      <span className="w-16 shrink-0">Spoken in</span>
      <select
        aria-label="Spoken language"
        className="flex-1 rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-xs text-neutral-200"
        value={shared ?? ''}
        onChange={(event) => {
          const language = TRANSCRIPTION_LANGUAGES.find(
            (candidate) => candidate === event.target.value,
          );
          if (language !== undefined) {
            void applyEdit({
              type: 'media.setLanguage',
              changes: speaking.map((item) => ({ mediaId: item.id, language })),
            });
          }
        }}
      >
        {shared === undefined ? <option value="">Mixed</option> : null}
        {TRANSCRIPTION_LANGUAGES.map((language) => (
          <option key={language} value={language}>
            {LANGUAGE_LABELS[language]}
            {language === 'taglish' ? ' (Tagalog + English)' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
