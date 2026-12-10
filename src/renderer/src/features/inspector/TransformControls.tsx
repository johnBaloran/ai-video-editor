import { useState } from 'react';
import type { ReactElement } from 'react';

import { displaySize } from '../../../../shared/model/media';
import type { MediaItem } from '../../../../shared/model/media';
import { IDENTITY_TRANSFORM } from '../../../../shared/model/timeline';
import type { Clip, SequenceTimeline, Transform } from '../../../../shared/model/timeline';
import { fillTransform } from '../../../../shared/timeline/transform';
import { setOpacityPreview, setTransformPreview } from '../../state/store';
import { sendTimelineCommand } from '../timeline/run-action';

interface TransformControlsProps {
  readonly sequence: SequenceTimeline;
  /** Selected clips on video tracks. */
  readonly clips: readonly Clip[];
  readonly media: ReadonlyMap<string, MediaItem>;
}

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800';

/** Fit / Fill for any selection; scale and position sliders for a single clip. */
export function TransformControls({
  sequence,
  clips,
  media,
}: TransformControlsProps): ReactElement {
  const frame = { width: sequence.sequence.width, height: sequence.sequence.height };
  const apply = (targets: readonly Clip[], transform: Transform | null): void => {
    if (targets.length > 0) {
      sendTimelineCommand({
        type: 'clip.transform',
        sequenceId: sequence.sequence.id,
        clipIds: targets.map((clip) => clip.id),
        transform,
      });
    }
  };
  /** Fill depends on each picture's shape, so clips are grouped by the transform they need. */
  const fill = (): void => {
    const groups = new Map<string, { transform: Transform; clips: Clip[] }>();
    for (const clip of clips) {
      const video = media.get(clip.mediaId)?.info.video ?? null;
      if (video !== null) {
        const transform = fillTransform(displaySize(video), frame);
        const key = JSON.stringify(transform);
        groups.set(key, { transform, clips: [...(groups.get(key)?.clips ?? []), clip] });
      }
    }
    for (const group of groups.values()) {
      apply(group.clips, group.transform);
    }
  };

  return (
    <section className="mt-3 border-t border-neutral-800 pt-2" aria-label="Transform">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Transform
      </h3>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={button}
          title="Show the whole picture inside the frame"
          onClick={() => {
            apply(clips, null);
          }}
        >
          Fit
        </button>
        <button
          type="button"
          className={button}
          title="Cover the whole frame, cropping the rest (e.g. landscape footage in a 9:16 reel)"
          onClick={fill}
        >
          Fill frame
        </button>
      </div>
      {clips.length === 1 && clips[0] !== undefined ? (
        // Keyed so the sliders reset when the committed transform changes (e.g. undo).
        <Sliders
          key={JSON.stringify(clips[0].transform ?? null)}
          clip={clips[0]}
          onCommit={(transform) => {
            apply([...clips], transform);
          }}
        />
      ) : null}
      {clips.length === 1 && clips[0] !== undefined ? (
        <OpacitySlider
          key={String(clips[0].opacity ?? 1)}
          clip={clips[0]}
          onCommit={(opacity) => {
            sendTimelineCommand({
              type: 'clip.opacity',
              sequenceId: sequence.sequence.id,
              clipIds: clips.map((clip) => clip.id),
              opacity,
            });
          }}
        />
      ) : null}
      <p className="mt-2 text-[11px] text-neutral-600">
        Drag the picture in the viewer to reposition it.
      </p>
    </section>
  );
}

function Sliders({
  clip,
  onCommit,
}: {
  readonly clip: Clip;
  readonly onCommit: (transform: Transform) => void;
}): ReactElement {
  const [value, setValue] = useState<Transform>(clip.transform ?? IDENTITY_TRANSFORM);
  const change = (next: Transform): void => {
    setValue(next);
    setTransformPreview({ clipId: clip.id, transform: next });
  };
  const commit = (): void => {
    setTransformPreview(null);
    if (JSON.stringify(value) !== JSON.stringify(clip.transform ?? IDENTITY_TRANSFORM)) {
      onCommit(value);
    }
  };
  const slider = (
    label: string,
    key: keyof Transform,
    min: number,
    max: number,
    shown: (v: number) => string,
  ): ReactElement => (
    <label className="mt-1.5 flex items-center gap-2 text-xs text-neutral-400">
      <span className="w-12">{label}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={0.01}
        value={value[key]}
        className="flex-1 accent-sky-500"
        onChange={(event) => {
          change({ ...value, [key]: Number(event.target.value) });
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="w-12 text-right font-mono text-neutral-200">{shown(value[key])}</span>
    </label>
  );
  const percent = (v: number): string => `${String(Math.round(v * 100))}%`;
  return (
    <div className="mt-1">
      {slider('Scale', 'scale', 0.25, 4, percent)}
      {slider('X', 'x', -1, 1, percent)}
      {slider('Y', 'y', -1, 1, percent)}
    </div>
  );
}

/** Opacity 0–100%: lower tracks show through. Previews live; commits on release. */
function OpacitySlider({
  clip,
  onCommit,
}: {
  readonly clip: Clip;
  readonly onCommit: (opacity: number) => void;
}): ReactElement {
  const [value, setValue] = useState(clip.opacity ?? 1);
  const commit = (): void => {
    setOpacityPreview(null);
    if (value !== (clip.opacity ?? 1)) {
      onCommit(value);
    }
  };
  return (
    <label className="mt-1.5 flex items-center gap-2 text-xs text-neutral-400">
      <span className="w-12">Opacity</span>
      <input
        type="range"
        aria-label="Opacity"
        min={0}
        max={1}
        step={0.01}
        value={value}
        className="flex-1 accent-sky-500"
        onChange={(event) => {
          const next = Number(event.target.value);
          setValue(next);
          setOpacityPreview({ clipId: clip.id, opacity: next });
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="w-12 text-right font-mono text-neutral-200">
        {String(Math.round(value * 100))}%
      </span>
    </label>
  );
}
