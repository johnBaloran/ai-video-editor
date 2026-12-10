import { useState } from 'react';
import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { MediaItem } from '../../../../shared/model/media';
import { NEUTRAL_AUDIO } from '../../../../shared/model/timeline';
import type { AudioParams, Clip, SequenceTimeline } from '../../../../shared/model/timeline';
import { keyDb } from '../../../../shared/timeline/audio-mix';
import { call, useAppState } from '../../state/store';
import { sendTimelineCommand } from '../timeline/run-action';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';
const field =
  'w-14 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-xs text-neutral-200';

/** A sound clip's mix: level, fades, EQ, noise reduction, ducking and level keyframes. */
export function AudioControls({
  sequence,
  clip,
  item,
}: {
  readonly sequence: SequenceTimeline;
  readonly clip: Clip;
  readonly item: MediaItem | undefined;
}): ReactElement {
  const audio = clip.audio ?? NEUTRAL_AUDIO;
  const playhead = useAppState((state) => state.timelineView.playhead);
  const rate = sequence.sequence.frameRate;
  const fps = rate.num / rate.den;
  const send = (next: AudioParams): void => {
    sendTimelineCommand({
      type: 'clip.audio',
      sequenceId: sequence.sequence.id,
      clipIds: [clip.id],
      audio: next,
    });
  };
  const denoised = item?.derived.denoised?.status;
  const offset = playhead - clip.start;
  const inside = offset >= 0 && offset < clip.duration;
  return (
    <section className="mt-3 border-t border-neutral-800 pt-2" aria-label="Sound">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
          Sound
        </h3>
        <button
          type="button"
          className={button}
          disabled={clip.audio === undefined}
          onClick={() => {
            sendTimelineCommand({
              type: 'clip.audio',
              sequenceId: sequence.sequence.id,
              clipIds: [clip.id],
              audio: null,
            });
          }}
        >
          Reset
        </button>
      </div>
      {/* Keyed so the sliders follow the committed mix (e.g. after undo). */}
      <Slider
        key={`gain:${String(audio.gainDb)}`}
        label="Level"
        unit="dB"
        min={-30}
        max={12}
        step={0.5}
        value={audio.gainDb}
        onCommit={(gainDb) => {
          send({ ...audio, gainDb });
        }}
      />
      {(['low', 'mid', 'high'] as const).map((band) => (
        <Slider
          key={`${band}:${String(audio.eq[band])}`}
          label={band === 'low' ? 'Low' : band === 'mid' ? 'Mid' : 'High'}
          unit="dB"
          min={-12}
          max={12}
          step={0.5}
          value={audio.eq[band]}
          onCommit={(value) => {
            send({ ...audio, eq: { ...audio.eq, [band]: value } });
          }}
        />
      ))}
      <Slider
        key={`duck:${String(audio.duckDb)}`}
        label="Duck"
        unit="dB"
        min={0}
        max={24}
        step={1}
        value={audio.duckDb}
        title="Lower this clip while other tracks have sound — music under a voice"
        onCommit={(duckDb) => {
          send({ ...audio, duckDb });
        }}
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-neutral-400">
        {(['fadeIn', 'fadeOut'] as const).map((edge) => (
          <label key={edge} className="flex items-center gap-1">
            {edge === 'fadeIn' ? 'Fade in' : 'Fade out'}
            <input
              aria-label={edge === 'fadeIn' ? 'Fade in seconds' : 'Fade out seconds'}
              type="number"
              min={0}
              step={0.1}
              className={field}
              key={`${edge}:${String(audio[edge])}`}
              defaultValue={Number((audio[edge] / fps).toFixed(2))}
              onBlur={(event) => {
                const seconds = Number(event.target.value);
                if (!Number.isFinite(seconds)) {
                  return;
                }
                const frames = Math.min(clip.duration, Math.max(0, Math.round(seconds * fps)));
                if (frames !== audio[edge]) {
                  send({ ...audio, [edge]: toFrames(frames) });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.currentTarget.blur();
                }
              }}
            />
            s
          </label>
        ))}
      </div>
      <label className="mt-1.5 flex items-center gap-2 text-xs text-neutral-300">
        <input
          type="checkbox"
          checked={audio.denoise}
          onChange={(event) => {
            send({ ...audio, denoise: event.target.checked });
            if (event.target.checked) {
              void call('media:denoise', { mediaIds: [clip.mediaId] });
            }
          }}
        />
        Reduce background noise
        {audio.denoise && denoised !== 'ready' ? (
          <span className="text-neutral-500">
            {denoised === 'failed' ? '— couldn’t prepare it' : '— preparing…'}
          </span>
        ) : null}
      </label>
      <div className="mt-1.5 text-xs text-neutral-400">
        <button
          type="button"
          className={button}
          disabled={!inside}
          title="Add a level keyframe at the playhead (then change the level there)"
          onClick={() => {
            const keys = [
              ...audio.keys.filter((key) => key.frame !== offset),
              { frame: toFrames(offset), gainDb: keyDb(audio, offset) },
            ].sort((a, b) => a.frame - b.frame);
            send({ ...audio, keys });
          }}
        >
          + Level keyframe
        </button>
        {audio.keys.length > 0 ? (
          <ul className="mt-1" aria-label="Level keyframes">
            {audio.keys.map((key, index) => (
              <li key={key.frame} className="flex items-center gap-2 py-0.5">
                <span className="w-16 font-mono text-neutral-500">
                  {(key.frame / fps).toFixed(2)} s
                </span>
                <input
                  aria-label={`Keyframe ${String(index + 1)} level`}
                  type="number"
                  min={-60}
                  max={12}
                  step={0.5}
                  className={field}
                  key={`${String(key.frame)}:${String(key.gainDb)}`}
                  defaultValue={key.gainDb}
                  onBlur={(event) => {
                    const gainDb = Math.min(12, Math.max(-60, Number(event.target.value)));
                    if (Number.isFinite(gainDb) && gainDb !== key.gainDb) {
                      send({
                        ...audio,
                        keys: audio.keys.map((other, at) =>
                          at === index ? { ...other, gainDb } : other,
                        ),
                      });
                    }
                  }}
                />
                dB
                <button
                  type="button"
                  aria-label={`Remove keyframe ${String(index + 1)}`}
                  className="px-1 text-neutral-500 hover:text-white"
                  onClick={() => {
                    send({ ...audio, keys: audio.keys.filter((_, at) => at !== index) });
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

function Slider({
  label,
  unit,
  min,
  max,
  step,
  value,
  title,
  onCommit,
}: {
  readonly label: string;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly title?: string;
  readonly onCommit: (value: number) => void;
}): ReactElement {
  const [current, setCurrent] = useState(value);
  const commit = (): void => {
    if (current !== value) {
      onCommit(current);
    }
  };
  return (
    <label className="flex items-center gap-2 py-0.5 text-xs text-neutral-400" title={title}>
      <span className="w-12">{label}</span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={current}
        className="flex-1 accent-sky-500"
        onChange={(event) => {
          setCurrent(Number(event.target.value));
        }}
        onDoubleClick={() => {
          setCurrent(0);
          onCommit(0);
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="w-14 text-right font-mono text-neutral-200">
        {current > 0 ? '+' : ''}
        {current} {unit}
      </span>
    </label>
  );
}
