/**
 * Where a transition sits and whether it can play: it needs a clip ending exactly where its clip
 * starts, both clips long enough to hold their half, and media beyond the cut on both sides (the
 * outgoing clip plays on past its out point, the incoming one starts before its in point).
 */
import type { Clip, SequenceTimeline, Track, Transition } from '../model/timeline';
import type { MediaLookup } from './media-facts';
import { sourceUnits } from './speed';

/** Frames of the transition before the cut (the rest come after it). */
export function framesBeforeCut(transition: Transition): number {
  return Math.floor(transition.duration / 2);
}

/** Sequence frames [start, end) during which a clip's incoming transition plays. */
export function transitionWindow(
  clip: Clip,
): { readonly start: number; readonly end: number } | null {
  if (clip.transition === undefined) {
    return null;
  }
  const start = clip.start - framesBeforeCut(clip.transition);
  return { start, end: start + clip.transition.duration };
}

/** The clip just before `clip` on its track, ending exactly where it starts. */
export function outgoingClip(state: SequenceTimeline, clip: Clip): Clip | undefined {
  return state.clips.find(
    (other) => other.trackId === clip.trackId && other.start + other.duration === clip.start,
  );
}

/** Why `transition` can't go into `clip`, or null when it can. */
export function transitionProblem(
  state: SequenceTimeline,
  clip: Clip,
  transition: Transition,
  media: MediaLookup,
): string | null {
  const track: Track | undefined = state.tracks.find((candidate) => candidate.id === clip.trackId);
  if (track === undefined) {
    return 'The clip is on a track that no longer exists';
  }
  if ((track.kind === 'audio') !== (transition.kind === 'crossfade')) {
    return track.kind === 'audio'
      ? 'Sound clips can only crossfade'
      : 'Crossfades are for sound clips';
  }
  const previous = outgoingClip(state, clip);
  if (previous === undefined) {
    return 'A transition needs a clip right before this one on the same track';
  }
  const before = framesBeforeCut(transition);
  const after = transition.duration - before;
  if (before > previous.duration || after > clip.duration) {
    return 'The transition is longer than the clips either side of it';
  }
  const rate = state.sequence.frameRate;
  const incoming = media(clip.mediaId);
  const outgoing = media(previous.mediaId);
  if (incoming === undefined || outgoing === undefined) {
    return 'The clips’ media is no longer in the project';
  }
  // The incoming clip starts `before` frames early; the outgoing one runs `after` frames late.
  if (
    incoming.still !== true &&
    clip.sourceIn + sourceUnits(clip, 0 - before, rate, incoming.rate, 'floor') < 0
  ) {
    return 'There isn’t enough footage before the next clip’s start for the transition';
  }
  if (outgoing.still !== true) {
    const used = sourceUnits(previous, previous.duration + after, rate, outgoing.rate, 'ceil');
    if (previous.sourceIn + used > outgoing.length) {
      return 'There isn’t enough footage after the previous clip’s end for the transition';
    }
  }
  return null;
}

/** The clip with no incoming transition (a plain cut). */
export function withoutTransition(clip: Clip): Clip {
  return {
    id: clip.id,
    trackId: clip.trackId,
    mediaId: clip.mediaId,
    start: clip.start,
    duration: clip.duration,
    sourceIn: clip.sourceIn,
    linkId: clip.linkId,
    ...(clip.transform === undefined ? {} : { transform: clip.transform }),
    ...(clip.colour === undefined ? {} : { colour: clip.colour }),
    ...(clip.opacity === undefined ? {} : { opacity: clip.opacity }),
    ...(clip.speed === undefined ? {} : { speed: clip.speed }),
    ...(clip.effects === undefined ? {} : { effects: clip.effects }),
    ...(clip.audio === undefined ? {} : { audio: clip.audio }),
    ...(clip.person === undefined ? {} : { person: clip.person }),
  };
}

/** The clip at normal speed (keeping its transition and look). */
export function withoutSpeed(clip: Clip): Clip {
  const { transition } = clip;
  const base = withoutTransition({ ...clip, speed: undefined });
  return transition === undefined ? base : { ...base, transition };
}

/** The state with every transition that can no longer play removed (after trims, moves…). */
export function withoutBrokenTransitions(
  state: SequenceTimeline,
  media: MediaLookup,
): SequenceTimeline {
  const broken = new Set(
    state.clips
      .filter(
        (clip) =>
          clip.transition !== undefined &&
          transitionProblem(state, clip, clip.transition, media) !== null,
      )
      .map((clip) => clip.id),
  );
  return broken.size === 0
    ? state
    : {
        ...state,
        clips: state.clips.map((clip) => (broken.has(clip.id) ? withoutTransition(clip) : clip)),
      };
}
