/**
 * Loads a clip's footage analysis and body-pose moments from the project cache, once per
 * clip and version, for any panel that needs them.
 */
import { TranscriptSchema } from '../../../../shared/transcript';
import type { Transcript } from '../../../../shared/transcript';
import { useEffect, useState } from 'react';

import { FootageAnalysisSchema } from '../../../../shared/analysis/shots';
import type { FootageAnalysis } from '../../../../shared/analysis/shots';
import { readMaskIndex } from '../../../../shared/masks/mask-file';
import { poseMoments } from '../../../../shared/masks/pose';
import type { PoseMoment } from '../../../../shared/masks/pose';
import type { StoredNote } from '../../../../shared/analysis/search';
import { useAppState } from '../../state/store';
import { mediaUrl } from '../../../../shared/media-urls';
import type { MediaItem } from '../../../../shared/model/media';

const analyses = new Map<string, Promise<FootageAnalysis | null>>();
const poses = new Map<string, Promise<readonly PoseMoment[]>>();

/** A clip's footage analysis (cached per version). */
export function loadAnalysis(mediaId: string, version: string): Promise<FootageAnalysis | null> {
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

/** A clip's shot descriptions, kept current as they're made or edited. */
export function useDescriptions(item: MediaItem | undefined): readonly StoredNote[] {
  const [notes, setNotes] = useState<{ mediaId: string; notes: readonly StoredNote[] } | null>(
    null,
  );
  const mediaId = item?.id;
  useEffect(() => {
    if (mediaId === undefined) {
      return undefined;
    }
    let live = true;
    const load = (): void => {
      void window.api.invoke('footage:notes', { mediaId, source: 'description' }).then((result) => {
        if (live && result.ok) {
          setNotes({ mediaId, notes: result.value });
        }
      });
    };
    load();
    const stop = window.api.on('footage:notesChanged', (event) => {
      if (event.mediaId === mediaId) {
        load();
      }
    });
    return () => {
      live = false;
      stop();
    };
  }, [mediaId]);
  return notes !== null && notes.mediaId === mediaId ? notes.notes : [];
}

/** Whether AI features can be used right now (on, with a key saved). */
export function useAiReady(): boolean | null {
  const [ready, setReady] = useState<boolean | null>(null);
  const settingsOpen = useAppState((state) => state.settingsOpen);
  useEffect(() => {
    if (settingsOpen) {
      return undefined;
    }
    let live = true;
    void window.api.invoke('ai:getStatus', {}).then((result) => {
      if (live && result.ok) {
        setReady(result.value.enabled && result.value.hasKey);
      }
    });
    return () => {
      live = false;
    };
  }, [settingsOpen]);
  return ready;
}

const transcripts = new Map<string, Promise<Transcript | null>>();

function loadTranscript(mediaId: string, version: string): Promise<Transcript | null> {
  const key = `${mediaId}|${version}`;
  let pending = transcripts.get(key);
  if (pending === undefined) {
    pending = fetch(mediaUrl('transcript', mediaId, version))
      .then((response) => response.json())
      .then((json: unknown) => {
        const parsed = TranscriptSchema.safeParse(json);
        return parsed.success ? parsed.data : null;
      })
      .catch(() => null);
    transcripts.set(key, pending);
  }
  return pending;
}

export function useTranscript(item: MediaItem | undefined): Transcript | null {
  const derived = item?.derived.transcript;
  return useLoaded(item?.id, derived?.status === 'ready' ? derived.version : null, loadTranscript);
}
