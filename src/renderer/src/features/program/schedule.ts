/**
 * Timeline playback scheduling, as pure functions: which clip plays on a track at a
 * frame, where its source should be, and what comes next. Unit-tested without a browser.
 */
import { toFrames } from '../../../../shared/brand';
import type { Clip, SequenceTimeline, Track } from '../../../../shared/model/timeline';
import type { MediaFacts } from '../../../../shared/timeline/media-facts';
import { playedFrames } from '../../../../shared/timeline/speed';
import { convertFrames, framesToSeconds } from '../../../../shared/time';
import type { Rational } from '../../../../shared/time';

/** Seek to start + 0.1 ms before playing (a full first frame), the frame centre when paused. */
export type SeekTarget = 'centre' | 'start';
const START_EPSILON_SECONDS = 0.0001;

export function clipsOnTrack(sequence: SequenceTimeline, trackId: string): Clip[] {
  return sequence.clips
    .filter((clip) => clip.trackId === trackId)
    .sort((a, b) => a.start - b.start);
}

export function clipAt(clips: readonly Clip[], frame: number): Clip | undefined {
  return clips.find((clip) => clip.start <= frame && frame < clip.start + clip.duration);
}

/** The first clip starting after `frame` (what to pre-roll). */
export function nextClipAfter(clips: readonly Clip[], frame: number): Clip | undefined {
  return clips.find((clip) => clip.start > frame);
}

/** Seconds into the clip's source for sequence frame `frame` (which must be inside the clip). */
export function sourceSeconds(
  clip: Clip,
  frame: number,
  sequenceRate: Rational,
  facts: MediaFacts,
  target: SeekTarget,
): number {
  if (clip.speed !== undefined) {
    // Through the speed curve: source played up to the middle (or start) of this frame.
    const into = frame - clip.start + (target === 'centre' ? 0.5 : 0);
    const seconds =
      framesToSeconds(clip.sourceIn, facts.rate) +
      (playedFrames(clip.speed, into) * sequenceRate.den) / sequenceRate.num;
    return target === 'centre' ? seconds : seconds + START_EPSILON_SECONDS;
  }
  const offset = convertFrames(toFrames(frame - clip.start), sequenceRate, facts.rate, 'floor');
  const sourceFrame = toFrames(clip.sourceIn + offset);
  const seconds = framesToSeconds(sourceFrame, facts.rate);
  return target === 'centre'
    ? seconds + facts.rate.den / facts.rate.num / 2
    : seconds + START_EPSILON_SECONDS;
}

/**
 * Where a clip's source should be `elapsedSeconds` after its first frame was due — used to
 * measure and correct drift while playing.
 */
export function expectedSourceSeconds(
  clip: Clip,
  facts: MediaFacts,
  elapsedSeconds: number,
  sequenceRate: Rational,
): number {
  const elapsed = Math.max(0, elapsedSeconds);
  if (clip.speed === undefined) {
    return framesToSeconds(clip.sourceIn, facts.rate) + elapsed;
  }
  const fps = sequenceRate.num / sequenceRate.den;
  return framesToSeconds(clip.sourceIn, facts.rate) + playedFrames(clip.speed, elapsed * fps) / fps;
}

/** Video tracks that are shown, top first (V2 covers V1). */
export function visibleVideoTracks(sequence: SequenceTimeline): Track[] {
  return sequence.tracks
    .filter((track) => track.kind === 'video' && !track.hidden)
    .sort((a, b) => b.index - a.index);
}

/** The clip whose picture is on screen at `frame`: the top visible video track with a clip. */
export function topVideoClip(sequence: SequenceTimeline, frame: number): Clip | undefined {
  for (const track of visibleVideoTracks(sequence)) {
    const clip = clipAt(clipsOnTrack(sequence, track.id), frame);
    if (clip !== undefined) {
      return clip;
    }
  }
  return undefined;
}

/** The sequence frame `elapsedMs` after `startFrame` began playing. */
export function frameAtElapsed(startFrame: number, elapsedMs: number, rate: Rational): number {
  return startFrame + Math.floor((elapsedMs * rate.num) / (1000 * rate.den));
}

/** When (ms after play started at `startFrame`) sequence frame `frame` is due. */
export function elapsedAtFrame(startFrame: number, frame: number, rate: Rational): number {
  return ((frame - startFrame) * 1000 * rate.den) / rate.num;
}
