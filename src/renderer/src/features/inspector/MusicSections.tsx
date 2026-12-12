import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import type { MediaItem } from '../../../../shared/model/media';
import { musicSections } from '../../../../shared/music-sections';
import type { MusicSection } from '../../../../shared/music-sections';
import { call } from '../../state/store';

const LABELS: Readonly<Record<MusicSection['label'], string>> = {
  intro: 'Intro',
  build: 'Build',
  drop: 'Drop',
  break: 'Break',
  verse: 'Verse',
  outro: 'Outro',
};

const clock = (seconds: number): string =>
  `${String(Math.floor(seconds / 60))}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** A song's sections (from its loudness over time), once its beats are detected. */
export function MusicSections({ item }: { readonly item: MediaItem }): ReactElement | null {
  const [sections, setSections] = useState<{ id: string; list: readonly MusicSection[] } | null>(
    null,
  );
  const detected = item.tempo !== null;
  useEffect(() => {
    if (!detected) {
      return undefined;
    }
    let live = true;
    void call('media:rhythm', { mediaId: item.id }).then((result) => {
      if (live && result.ok && result.value?.energyDb !== undefined) {
        const beats = result.value.beatsUs.map((us) => us / 1_000_000);
        setSections({ id: item.id, list: musicSections(result.value.energyDb, beats) });
      }
    });
    return () => {
      live = false;
    };
  }, [item.id, detected]);
  const list = sections !== null && sections.id === item.id ? sections.list : [];
  if (list.length < 2) {
    return null;
  }
  return (
    <div className="flex justify-between gap-3 py-0.5 text-xs" data-testid="music-sections">
      <span className="text-neutral-500">Sections</span>
      <span className="text-right text-neutral-200">
        {list.map((section) => `${LABELS[section.label]} ${clock(section.from)}`).join(' · ')}
      </span>
    </div>
  );
}
