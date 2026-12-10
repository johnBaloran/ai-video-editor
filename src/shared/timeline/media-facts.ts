/**
 * What the timeline needs to know about a media item: which streams it has, the rate of its
 * source units, and how many source units long it is.
 */
import { toFrames } from '../brand';
import type { Frames } from '../brand';
import { isStill } from '../model/media';
import type { MediaInfo, MediaRole } from '../model/media';
import type { Rational } from '../time';

export interface MediaFacts {
  readonly id: string;
  readonly hasVideo: boolean;
  readonly hasAudio: boolean;
  /** Rate of source units: the video frame rate, or the sample rate for audio-only media. */
  readonly rate: Rational;
  /** Whole source units available (frames or samples). */
  readonly length: Frames;
  /** A read-only reference: never allowed on a timeline. */
  readonly reference: boolean;
  /** A still image: the same picture for as long as it's held. */
  readonly still?: boolean;
}

/** Stills can be held for up to 24 hours (in their nominal frame rate). */
const STILL_SECONDS = 24 * 60 * 60;

export type MediaLookup = (mediaId: string) => MediaFacts | undefined;

export function sourceRate(info: MediaInfo): Rational | null {
  if (info.video !== null) {
    return info.video.frameRate;
  }
  if (info.audio !== null) {
    return { num: info.audio.sampleRate, den: 1 };
  }
  return null;
}

/** floor(durationUs × rate / 1e6), exactly. */
export function sourceLength(durationUs: number, rate: Rational): Frames {
  const units = (BigInt(durationUs) * BigInt(rate.num)) / (BigInt(rate.den) * 1_000_000n);
  return toFrames(Number(units));
}

export function mediaFacts(id: string, info: MediaInfo, role: MediaRole): MediaFacts | undefined {
  const rate = sourceRate(info);
  if (rate === null) {
    return undefined;
  }
  const still = isStill(info);
  return {
    id,
    hasVideo: info.video !== null,
    hasAudio: info.audio !== null,
    rate,
    length: still
      ? toFrames(Math.floor((STILL_SECONDS * rate.num) / rate.den))
      : sourceLength(info.durationUs, rate),
    reference: role === 'reference',
    ...(still ? { still: true } : {}),
  };
}
