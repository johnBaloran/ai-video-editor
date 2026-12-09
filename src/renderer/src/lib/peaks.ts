/** Waveform peaks (one byte per 10 ms) fetched once per media item and version, then shared. */
import { useEffect, useState } from 'react';

import { mediaUrl } from '../../../shared/media-urls';
import type { MediaItem } from '../../../shared/model/media';

/** Peaks per second of source (matches WaveformBuilder in main). */
export const PEAKS_PER_SECOND = 100;

const cache = new Map<string, Promise<Uint8Array | null>>();

function loadPeaks(mediaId: string, version: string): Promise<Uint8Array | null> {
  const key = `${mediaId}@${version}`;
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const loading = fetch(mediaUrl('waveform', mediaId, version))
    .then(async (response) => (response.ok ? new Uint8Array(await response.arrayBuffer()) : null))
    .catch(() => null);
  cache.set(key, loading);
  return loading;
}

export function usePeaks(item: MediaItem | undefined): Uint8Array | null {
  const waveform = item?.derived.waveform;
  const key =
    item !== undefined && waveform?.status === 'ready' ? `${item.id}@${waveform.version}` : null;
  const [loaded, setLoaded] = useState<{ key: string; peaks: Uint8Array | null } | null>(null);
  const id = item?.id;
  const version = waveform?.version;
  useEffect(() => {
    if (key === null || id === undefined || version === undefined) {
      return undefined;
    }
    let active = true;
    void loadPeaks(id, version).then((peaks) => {
      if (active) {
        setLoaded({ key, peaks });
      }
    });
    return () => {
      active = false;
    };
  }, [key, id, version]);
  return loaded !== null && loaded.key === key ? loaded.peaks : null;
}
