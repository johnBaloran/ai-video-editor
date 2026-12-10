/**
 * Compare sync: slot n of a generated sequence (its n-th range marker) matches shot n
 * of the reference. A playhead p% into a slot shows the reference p% into the matching shot, and
 * during playback the reference runs at shot length ÷ slot length so both cut together. Pure.
 */
import type { Shot } from '../../../../shared/model/style-profile';
import type { SequenceTimeline } from '../../../../shared/model/timeline';
import type { Rational } from '../../../../shared/time';

export interface ReferencePosition {
  /** Index of the slot (and shot) the playhead is in. */
  readonly index: number;
  /** Where the reference should be, in seconds. */
  readonly seconds: number;
  /** Playback speed that keeps the reference in step with the slot. */
  readonly rate: number;
}

/** The sequence's slots (range markers) in timeline order. */
export function slotsOf(sequence: SequenceTimeline): { start: number; duration: number }[] {
  return sequence.markers
    .filter((marker) => marker.duration > 0)
    .sort((a, b) => a.start - b.start)
    .map((marker) => ({ start: marker.start, duration: marker.duration }));
}

export function referencePosition(
  playhead: number,
  slots: readonly { readonly start: number; readonly duration: number }[],
  shots: readonly Shot[],
  referenceRate: Rational,
  sequenceRate: Rational,
): ReferencePosition | null {
  const index = slots.findIndex(
    (slot) => playhead >= slot.start && playhead < slot.start + slot.duration,
  );
  const slot = slots[index];
  // A loose recipe repeats the reference's pattern, so slot n follows shot n mod the shot count.
  const shot = shots.length === 0 ? undefined : shots[index % shots.length];
  if (slot === undefined || shot === undefined) {
    return null;
  }
  const referenceFps = referenceRate.num / referenceRate.den;
  const shotSeconds = shot.duration / referenceFps;
  const slotSeconds = (slot.duration * sequenceRate.den) / sequenceRate.num;
  const fraction = (playhead - slot.start) / slot.duration;
  return {
    index: index % shots.length,
    seconds: (shot.start + fraction * shot.duration) / referenceFps,
    // Video elements play between 0.0625× and 16×; keep to a comfortable range.
    rate: Math.min(4, Math.max(0.25, shotSeconds / slotSeconds)),
  };
}
