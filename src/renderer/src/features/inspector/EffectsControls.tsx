import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import type { Clip, Effect, EffectKind, SequenceTimeline } from '../../../../shared/model/timeline';
import { useAppState } from '../../state/store';
import { sendTimelineCommand } from '../timeline/run-action';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800';

/** Each preset: its name, default length in seconds and strength. */
const PRESETS: readonly { kind: EffectKind; name: string; seconds: number; amount: number }[] = [
  { kind: 'zoomPunch', name: 'Zoom punch', seconds: 0.4, amount: 0.6 },
  { kind: 'shake', name: 'Shake', seconds: 0.5, amount: 0.6 },
  { kind: 'flash', name: 'Flash', seconds: 0.25, amount: 0.9 },
  { kind: 'blurIn', name: 'Blur in', seconds: 0.5, amount: 0.7 },
];

const nameOf = (kind: EffectKind): string =>
  PRESETS.find((preset) => preset.kind === kind)?.name ?? kind;

/** Reel effects placed at the playhead (blur-in always at the clip's start). */
export function EffectsControls({
  sequence,
  clip,
}: {
  readonly sequence: SequenceTimeline;
  readonly clip: Clip;
}): ReactElement {
  const playhead = useAppState((state) => state.timelineView.playhead);
  const rate = sequence.sequence.frameRate;
  const effects = clip.effects ?? [];
  const send = (next: readonly Effect[]): void => {
    sendTimelineCommand({
      type: 'clip.effects',
      sequenceId: sequence.sequence.id,
      clipId: clip.id,
      effects: next.length === 0 ? null : next,
    });
  };
  const inside = playhead >= clip.start && playhead < clip.start + clip.duration;
  const add = (preset: (typeof PRESETS)[number]): void => {
    const at = preset.kind === 'blurIn' || !inside ? 0 : playhead - clip.start;
    const duration = Math.min(
      clip.duration - at,
      Math.max(1, Math.round((preset.seconds * rate.num) / rate.den)),
    );
    send([
      ...effects,
      { kind: preset.kind, at: toFrames(at), duration: toFrames(duration), amount: preset.amount },
    ]);
  };
  const seconds = (frames: number): string => ((frames * rate.den) / rate.num).toFixed(2);
  return (
    <section className="mt-3 border-t border-neutral-800 pt-2" aria-label="Effects">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Effects
      </h3>
      <div className="flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <button
            key={preset.kind}
            type="button"
            className={button}
            title={
              preset.kind === 'blurIn'
                ? 'Starts the clip blurred and brings it into focus'
                : 'Adds it at the playhead (or the clip start)'
            }
            onClick={() => {
              add(preset);
            }}
          >
            + {preset.name}
          </button>
        ))}
      </div>
      {effects.length > 0 ? (
        <ul className="mt-1.5 text-xs" aria-label="Clip effects">
          {effects.map((effect, index) => (
            <li
              key={`${effect.kind}:${String(effect.at)}:${String(index)}`}
              className="flex items-center justify-between py-0.5 text-neutral-300"
            >
              <span>
                {nameOf(effect.kind)}{' '}
                <span className="text-neutral-500">
                  at {seconds(effect.at)} s · {seconds(effect.duration)} s
                </span>
              </span>
              <button
                type="button"
                aria-label={`Remove ${nameOf(effect.kind)}`}
                className="px-1 text-neutral-500 hover:text-white"
                onClick={() => {
                  send(effects.filter((_, other) => other !== index));
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
