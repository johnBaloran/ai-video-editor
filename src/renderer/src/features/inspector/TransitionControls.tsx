import type { ReactElement } from 'react';

import { toFrames } from '../../../../shared/brand';
import { VIDEO_TRANSITIONS } from '../../../../shared/model/timeline';
import type {
  Clip,
  SequenceTimeline,
  Transition,
  TransitionKind,
} from '../../../../shared/model/timeline';
import type { MediaLookup } from '../../../../shared/timeline/media-facts';
import { outgoingClip, transitionProblem } from '../../../../shared/timeline/transitions';
import { sendTimelineCommand } from '../timeline/run-action';
import { TRANSITION_NAMES } from '../timeline/transition-names';

interface TransitionControlsProps {
  readonly sequence: SequenceTimeline;
  readonly clip: Clip;
  readonly lookup: MediaLookup;
}

const field =
  'rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-xs text-neutral-200';

/** The transition into this clip from the one before it: its style and length. */
export function TransitionControls({
  sequence,
  clip,
  lookup,
}: TransitionControlsProps): ReactElement {
  const rate = sequence.sequence.frameRate;
  const track = sequence.tracks.find((candidate) => candidate.id === clip.trackId);
  const audio = track?.kind === 'audio';
  const kinds: readonly TransitionKind[] = audio ? ['crossfade'] : VIDEO_TRANSITIONS;
  const defaultLength = Math.max(2, Math.round((rate.num / rate.den) * 0.5)); // half a second
  const current = clip.transition;
  const length = current?.duration ?? defaultLength;
  const candidate = (kind: TransitionKind, duration: number): Transition => ({
    kind,
    duration: toFrames(duration),
  });
  const problem = transitionProblem(sequence, clip, candidate(kinds[0] ?? 'dissolve', 2), lookup);

  /** Sets the transition, and a matching crossfade on the linked sound where one can play. */
  const apply = (transition: Transition | null): void => {
    const items: { clipId: string; transition: Transition | null }[] = [
      { clipId: clip.id, transition },
    ];
    // A picture transition carries over to the clip's own linked sound, as a crossfade.
    const linkedSound = audio
      ? []
      : sequence.clips.filter(
          (partner) =>
            partner.id !== clip.id &&
            clip.linkId !== null &&
            partner.linkId === clip.linkId &&
            sequence.tracks.find((candidateTrack) => candidateTrack.id === partner.trackId)
              ?.kind === 'audio',
        );
    for (const partner of linkedSound) {
      if (transition === null) {
        if (partner.transition !== undefined) {
          items.push({ clipId: partner.id, transition: null });
        }
        continue;
      }
      const sound = candidate('crossfade', transition.duration);
      if (transitionProblem(sequence, partner, sound, lookup) === null) {
        items.push({ clipId: partner.id, transition: sound });
      }
    }
    sendTimelineCommand({ type: 'clip.transition', sequenceId: sequence.sequence.id, items });
  };

  return (
    <section className="mt-3 border-t border-neutral-800 pt-2" aria-label="Transition">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Transition in
      </h3>
      {problem !== null && current === undefined ? (
        <p className="text-[11px] text-neutral-500">
          {outgoingClip(sequence, clip) === undefined
            ? 'Butt another clip right before this one to add a transition.'
            : problem}
        </p>
      ) : (
        <div className="flex items-center gap-2">
          <select
            aria-label="Transition style"
            className={`${field} min-w-0 flex-1`}
            value={current?.kind ?? ''}
            onChange={(event) => {
              const kind = kinds.find((option) => option === event.target.value);
              apply(kind === undefined ? null : candidate(kind, length));
            }}
          >
            <option value="">None (cut)</option>
            {kinds.map((kind) => (
              <option key={kind} value={kind}>
                {TRANSITION_NAMES[kind]}
              </option>
            ))}
          </select>
          <input
            aria-label="Transition length in frames"
            type="number"
            min={2}
            max={120}
            disabled={current === undefined}
            className={`${field} w-16`}
            // Keyed so an undo shows the committed length.
            key={String(length)}
            defaultValue={length}
            onBlur={(event) => {
              const frames = Math.round(Number(event.target.value));
              if (current !== undefined && Number.isFinite(frames) && frames !== length) {
                apply(candidate(current.kind, Math.min(120, Math.max(2, frames))));
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.currentTarget.blur();
              }
            }}
          />
          <span className="text-[11px] text-neutral-500">fr</span>
        </div>
      )}
    </section>
  );
}
