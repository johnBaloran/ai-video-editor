/**
 * What the timeline needs to know about a media item: which streams it has, the rate of its
 * source units, and how many source units long it is.
 */
import { toFrames } from '../brand';
import type { Frames } from '../brand';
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
  /** A read-only reference (ADR-0008): never allowed on a timeline. */
  readonly reference: boolean;
}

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
  return {
    id,
    hasVideo: info.video !== null,
    hasAudio: info.audio !== null,
    rate,
    length: sourceLength(info.durationUs, rate),
    reference: role === 'reference',
  };
}
