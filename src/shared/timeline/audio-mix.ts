/**
 * A sound clip's level over time, as pure functions: gain, level keyframes and fades combine
 * into one linear gain per frame. The preview sets its gain nodes from these; export turns the
 * same values into volume expressions.
 */
import { toFrames } from '../brand';
import type { AudioParams } from '../model/timeline';

export const dbToGain = (db: number): number => (db <= -60 ? 0 : Math.pow(10, db / 20));
export const gainToDb = (gain: number): number => (gain <= 0 ? -Infinity : 20 * Math.log10(gain));

/** Level keyframes in dB at `frame` (linear in dB between keys, held outside them). */
export function keyDb(audio: AudioParams, frame: number): number {
  const { keys } = audio;
  const first = keys[0];
  if (first === undefined) {
    return 0;
  }
  if (frame <= first.frame) {
    return first.gainDb;
  }
  for (let index = 1; index < keys.length; index++) {
    const a = keys[index - 1];
    const b = keys[index];
    if (a !== undefined && b !== undefined && frame < b.frame) {
      return a.gainDb + ((b.gainDb - a.gainDb) * (frame - a.frame)) / (b.frame - a.frame);
    }
  }
  return keys[keys.length - 1]?.gainDb ?? 0;
}

/** Linear gain at `frame` frames into a clip of `duration` frames (fades are equal-power). */
export function clipGain(audio: AudioParams | undefined, frame: number, duration: number): number {
  if (audio === undefined) {
    return 1;
  }
  const level = dbToGain(audio.gainDb + keyDb(audio, frame));
  const fadeIn =
    audio.fadeIn > 0 && frame < audio.fadeIn
      ? Math.sin(((frame + 0.5) / audio.fadeIn) * (Math.PI / 2))
      : 1;
  const fromEnd = duration - frame;
  const fadeOut =
    audio.fadeOut > 0 && fromEnd <= audio.fadeOut
      ? Math.sin(((fromEnd - 0.5) / audio.fadeOut) * (Math.PI / 2))
      : 1;
  return level * Math.max(0, fadeIn) * Math.max(0, fadeOut);
}

/** The mix for the part of a clip after its head moved `offset` frames (fade-in kept at the head). */
export function audioFrom(
  audio: AudioParams | undefined,
  offset: number,
  cutInside: boolean,
): AudioParams | undefined {
  if (audio === undefined || offset === 0) {
    return audio;
  }
  const keys = audio.keys
    .filter((key) => key.frame >= offset)
    .map((key) => ({ frame: toFrames(key.frame - offset), gainDb: key.gainDb }));
  const held =
    audio.keys.length > 0 && offset > 0
      ? [{ frame: toFrames(0), gainDb: keyDb(audio, offset) }]
      : [];
  return {
    ...audio,
    keys: keys[0]?.frame === 0 ? keys : [...held, ...keys],
    // A split's right half starts mid-clip: no fade in there.
    fadeIn: cutInside ? toFrames(0) : audio.fadeIn,
  };
}

/** The mix for a clip cut down to `duration` frames (a split's left half keeps no fade-out). */
export function audioUntil(
  audio: AudioParams | undefined,
  duration: number,
  cutInside: boolean,
): AudioParams | undefined {
  if (audio === undefined) {
    return undefined;
  }
  return {
    ...audio,
    keys: audio.keys.filter((key) => key.frame < duration),
    fadeIn: toFrames(Math.min(audio.fadeIn, duration)),
    fadeOut: cutInside ? toFrames(0) : toFrames(Math.min(audio.fadeOut, duration)),
  };
}

/** True when the mix changes nothing (stored as no mix at all). */
export function isNeutralAudio(audio: AudioParams): boolean {
  return (
    audio.gainDb === 0 &&
    audio.fadeIn === 0 &&
    audio.fadeOut === 0 &&
    audio.keys.length === 0 &&
    audio.eq.low === 0 &&
    audio.eq.mid === 0 &&
    audio.eq.high === 0 &&
    !audio.denoise &&
    audio.duckDb === 0
  );
}
