/**
 * Loads a clip's footage analysis and body-pose moments from the project cache, once per
 * clip and version, for any panel that needs them.
 */
import { useEffect, useState } from 'react';

import { FootageAnalysisSchema } from '../../../../shared/analysis/shots';
import type { FootageAnalysis } from '../../../../shared/analysis/shots';
import { readMaskIndex } from '../../../../shared/masks/mask-file';
import { poseMoments } from '../../../../shared/masks/pose';
import type { PoseMoment } from '../../../../shared/masks/pose';
import { mediaUrl } from '../../../../shared/media-urls';
import type { MediaItem } from '../../../../shared/model/media';

const analyses = new Map<string, Promise<FootageAnalysis | null>>();
const poses = new Map<string, Promise<readonly PoseMoment[]>>();

function loadAnalysis(mediaId: string, version: string): Promise<FootageAnalysis | null> {
  const key = `${mediaId}|${version}`;
  let pending = analyses.get(key);
  if (pending === undefined) {
    pending = fetch(mediaUrl('shots', mediaId, version))
      .then((response) => response.json())
      .then((json: unknown) => {
        const parsed = FootageAnalysisSchema.safeParse(json);
        return parsed.success ? parsed.data : null;
      })
      .catch(() => null);
    analyses.set(key, pending);
  }
  return pending;
}

function loadPose(mediaId: string, version: string): Promise<readonly PoseMoment[]> {
  const key = `${mediaId}|${version}`;
  let pending = poses.get(key);
  if (pending === undefined) {
    pending = fetch(mediaUrl('mask', mediaId, version))
      .then((response) => response.arrayBuffer())
      .then((buffer) => {
        const index = readMaskIndex(new Uint8Array(buffer));
        return index === null ? [] : poseMoments(index.landmarks, index.rate);
      })
      .catch(() => []);
    poses.set(key, pending);
  }
  return pending;
}

/** Loads something keyed by a ready derived asset's version; null until it's there. */
function useLoaded<T>(
  mediaId: string | undefined,
  version: string | null,
  load: (mediaId: string, version: string) => Promise<T>,
): T | null {
  const [loaded, setLoaded] = useState<{ key: string; value: T } | null>(null);
  const key = mediaId === undefined || version === null ? null : `${mediaId}|${version}`;
  useEffect(() => {
    if (mediaId === undefined || version === null) {
      return undefined;
    }
    let live = true;
    void load(mediaId, version).then((value) => {
      if (live) {
        setLoaded({ key: `${mediaId}|${version}`, value });
      }
    });
    return () => {
      live = false;
    };
  }, [mediaId, version, load]);
  return loaded !== null && loaded.key === key ? loaded.value : null;
}

const readyVersion = (item: MediaItem | undefined, kind: 'shots' | 'mask'): string | null => {
  const derived = item?.derived[kind];
  return derived?.status === 'ready' ? derived.version : null;
};

export function useFootageAnalysis(item: MediaItem | undefined): FootageAnalysis | null {
  return useLoaded(item?.id, readyVersion(item, 'shots'), loadAnalysis);
}

/** Pose moments (empty until person masks are made). */
export function usePoseMoments(item: MediaItem | undefined): readonly PoseMoment[] {
  return useLoaded(item?.id, readyVersion(item, 'mask'), loadPose) ?? [];
}
