import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import type { SearchHit } from '../../../../shared/analysis/search';
import { toFrames } from '../../../../shared/brand';
import type { MediaItem } from '../../../../shared/model/media';
import { formatTimecode } from '../../../../shared/time';
import { call, showInSource } from '../../state/store';
import { mediaName } from '../../../../shared/model/media';

const SHOWN = 20;
const DEBOUNCE_MS = 250;

/** What a moment is, in a few words (the note's own text, minus its prefix). */
function summary(hit: SearchHit): string {
  const words = hit.text.replace(/^shot /, '').split(' ');
  return words.slice(0, 6).join(' ');
}

/**
 * Moments in the footage matching the search box (from shot analysis; descriptions and
 * transcripts join later). Clicking one shows it in the Source viewer.
 */
export function FootageMoments({
  search,
  media,
}: {
  readonly search: string;
  readonly media: readonly MediaItem[];
}): ReactElement | null {
  const [hits, setHits] = useState<{ query: string; hits: readonly SearchHit[] } | null>(null);
  const query = search.trim();
  useEffect(() => {
    if (query.length === 0) {
      return undefined;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void call('footage:search', { query }).then((result) => {
        if (live && result.ok) {
          setHits({ query, hits: result.value });
        }
      });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const current = hits !== null && hits.query === query ? hits.hits : [];
  const byId = new Map(media.map((item) => [item.id, item]));
  const shown = current.filter((hit) => byId.has(hit.mediaId)).slice(0, SHOWN);
  if (query.length === 0 || shown.length === 0) {
    return null;
  }
  return (
    <section
      aria-label="Moments in your footage"
      className="max-h-48 shrink-0 overflow-y-auto border-b border-neutral-800 px-2 py-1.5"
    >
      <h3 className="mb-1 text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
        In your footage
      </h3>
      <ul className="space-y-0.5">
        {shown.map((hit) => {
          const item = byId.get(hit.mediaId);
          const rate = item?.info.video?.frameRate;
          return (
            <li key={`${hit.mediaId}-${hit.source}-${String(hit.from)}`}>
              <button
                type="button"
                className="flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-left text-xs hover:bg-neutral-800"
                onClick={() => {
                  showInSource(hit.mediaId, hit.from);
                }}
              >
                <span className="min-w-0 flex-1 truncate text-neutral-200">
                  {item === undefined ? null : mediaName(item)}
                </span>
                <span className="shrink-0 font-mono text-neutral-400">
                  {rate === undefined ? '' : formatTimecode(toFrames(hit.from), rate)}
                </span>
                <span className="hidden shrink-0 truncate text-neutral-500 sm:inline">
                  {summary(hit)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
