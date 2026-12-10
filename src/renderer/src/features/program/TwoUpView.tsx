import { useEffect, useRef } from 'react';
import type { ReactElement } from 'react';

import { mediaUrl } from '../../../../shared/media-urls';
import type { MediaItem } from '../../../../shared/model/media';
import type { TrimFrame } from '../../state/store';

/** While rolling or slipping: the two frames that meet (or bound the clip), side by side. */
export function TwoUpView({
  left,
  right,
  media,
}: {
  readonly left: TrimFrame;
  readonly right: TrimFrame;
  readonly media: readonly MediaItem[];
}): ReactElement {
  return (
    <div
      className="absolute inset-0 z-10 grid grid-cols-2 gap-1 bg-neutral-950 p-1"
      data-testid="two-up"
    >
      <Frame frame={left} media={media} />
      <Frame frame={right} media={media} />
    </div>
  );
}

function Frame({
  frame,
  media,
}: {
  readonly frame: TrimFrame;
  readonly media: readonly MediaItem[];
}): ReactElement {
  const video = useRef<HTMLVideoElement>(null);
  const item = media.find((candidate) => candidate.id === frame.mediaId);
  const proxy = item?.derived.proxy;
  const src =
    item === undefined
      ? undefined
      : item.proxyRecommended && proxy?.status === 'ready'
        ? mediaUrl('proxy', item.id, proxy.version)
        : mediaUrl('source', item.id);
  useEffect(() => {
    const element = video.current;
    if (element !== null && Math.abs(element.currentTime - frame.seconds) > 0.001) {
      element.currentTime = frame.seconds;
    }
  }, [frame.seconds, src]);
  return (
    <div className="relative flex min-h-0 items-center justify-center bg-black">
      <video
        ref={video}
        src={src}
        muted
        preload="auto"
        playsInline
        className="max-h-full max-w-full"
        onLoadedMetadata={(event) => {
          event.currentTarget.currentTime = frame.seconds;
        }}
      />
      <span className="absolute top-1 left-1 rounded bg-black/60 px-1.5 text-[11px] text-white">
        {frame.label}
      </span>
    </div>
  );
}
