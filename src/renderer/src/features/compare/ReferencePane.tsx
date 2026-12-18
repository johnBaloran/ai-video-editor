import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import { mediaUrl } from '../../../../shared/media-urls';
import type { StyleProfile } from '../../../../shared/model/style-profile';
import { EmptyState } from '../../components/Panel';
import { activeSequence, call, useAppState } from '../../state/store';
import { referencePosition, slotsOf } from './sync';
import { mediaName } from '../../../../shared/model/media';

/** The reference, following the timeline playhead slot by slot (muted). */
export function ReferencePane(): ReactElement {
  // Select the stable list, filter during render (a new array from a selector re-renders forever).
  const media = useAppState((state) => state.library.media);
  const references = useMemo(
    () =>
      media.filter(
        (item) => item.role === 'reference' && item.derived.analysis?.status === 'ready',
      ),
    [media],
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const reference = references.find((item) => item.id === chosen) ?? references[0];
  const version = reference?.derived.analysis?.version ?? null;
  const [profile, setProfile] = useState<{ key: string; value: StyleProfile | null } | null>(null);
  const key = reference === undefined || version === null ? null : `${reference.id}@${version}`;

  useEffect(() => {
    if (reference === undefined || key === null) {
      return undefined;
    }
    let active = true;
    void call('media:styleProfile', { mediaId: reference.id }).then((result) => {
      if (active && result.ok) {
        setProfile({ key, value: result.value });
      }
    });
    return () => {
      active = false;
    };
  }, [reference, key]);

  if (reference === undefined) {
    return (
      <EmptyState
        title="No analysed reference"
        detail="Import a reel with Import Reference… (⌥⌘I) to compare it with your cut."
      />
    );
  }
  const shots = profile?.key === key ? (profile.value?.shots ?? null) : null;
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-neutral-800 px-2 text-xs">
        <span className="text-neutral-500">Reference</span>
        <select
          aria-label="Reference to compare"
          className="min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-neutral-200"
          value={reference.id}
          onChange={(event) => {
            setChosen(event.target.value);
          }}
        >
          {references.map((item) => (
            <option key={item.id} value={item.id}>
              {mediaName(item)}
            </option>
          ))}
        </select>
      </div>
      {shots === null || profile?.value === null || profile === null ? (
        <EmptyState title="Loading analysis…" detail="" />
      ) : (
        <FollowingVideo
          src={mediaUrl('source', reference.id)}
          shots={shots}
          referenceRate={profile.value.frameRate}
        />
      )}
    </div>
  );
}

function FollowingVideo({
  src,
  shots,
  referenceRate,
}: {
  readonly src: string;
  readonly shots: StyleProfile['shots'];
  readonly referenceRate: StyleProfile['frameRate'];
}): ReactElement {
  const videoRef = useRef<HTMLVideoElement>(null);
  const sequence = useAppState(activeSequence);
  const playhead = useAppState((state) => state.timelineView.playhead);
  const playing = useAppState((state) => state.timelineView.playing);
  const position =
    sequence === undefined
      ? null
      : referencePosition(
          playhead,
          slotsOf(sequence),
          shots,
          referenceRate,
          sequence.sequence.frameRate,
        );

  useEffect(() => {
    const video = videoRef.current;
    if (video === null) {
      return;
    }
    if (position === null) {
      video.pause();
      return;
    }
    video.playbackRate = position.rate;
    // Re-seek only on a slot change or real drift, so playback stays smooth.
    if (!playing || Math.abs(video.currentTime - position.seconds) > 0.15) {
      video.currentTime = position.seconds;
    }
    if (playing && video.paused) {
      void video.play().catch(() => undefined);
    } else if (!playing && !video.paused) {
      video.pause();
    }
  }, [position, playing]);

  return (
    <div className="relative min-h-0 flex-1 bg-black" data-testid="compare-reference">
      <video
        ref={videoRef}
        src={src}
        muted
        playsInline
        preload="auto"
        className="absolute inset-0 h-full w-full object-contain"
      />
      <span
        className="absolute top-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-neutral-200"
        data-testid="compare-shot"
      >
        {position === null
          ? 'Outside the recipe’s slots'
          : `Shot ${String(position.index + 1)} of ${String(shots.length)} · ${position.rate.toFixed(2)}×`}
      </span>
    </div>
  );
}
