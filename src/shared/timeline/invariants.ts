/**
 * Rules every sequence must satisfy after every edit. The edit
 * engine rejects any command whose result breaks one, so an invalid timeline is never stored.
 */
import { sourceUnits } from './speed';
import { transitionProblem } from './transitions';
import { toFrames } from '../brand';
import type { Frames } from '../brand';
import { appError } from '../errors';
import { MAX_TIMELINE_FRAMES, TRACK_KINDS } from '../model/timeline';
import type { Clip, SequenceTimeline, Track, TextItem } from '../model/timeline';
import { err, ok } from '../result';
import type { Result } from '../result';
import type { MediaLookup } from './media-facts';

const invalid = (message: string): Result<void> => err(appError('VALIDATION', message));

export const clipEnd = (clip: Clip): number => clip.start + clip.duration;

function checkTracks(state: SequenceTimeline): Result<void> {
  const ids = new Set<string>();
  for (const track of state.tracks) {
    if (track.sequenceId !== state.sequence.id) {
      return invalid(`Track ${track.name} belongs to another sequence`);
    }
    if (ids.has(track.id)) {
      return invalid(`Track ${track.name} appears twice`);
    }
    ids.add(track.id);
  }
  for (const kind of TRACK_KINDS) {
    const indexes = state.tracks
      .filter((track) => track.kind === kind)
      .map((track) => track.index)
      .sort((a, b) => a - b);
    if (indexes.some((index, position) => index !== position)) {
      return invalid(`The ${kind} tracks are out of order`);
    }
  }
  return ok(undefined);
}

function checkClip(
  clip: Clip,
  track: Track | undefined,
  state: SequenceTimeline,
  media: MediaLookup,
): Result<void> {
  if (track === undefined) {
    return invalid('A clip is on a track that no longer exists');
  }
  const facts = media(clip.mediaId);
  if (facts === undefined) {
    return invalid(`A clip on ${track.name} uses media that is no longer in the project`);
  }
  if (facts.reference) {
    return invalid(`A clip on ${track.name} uses a reference, which can't be on a timeline`);
  }
  if (track.kind === 'video' ? !facts.hasVideo : !facts.hasAudio) {
    return invalid(`A clip on ${track.name} has no ${track.kind} to play there`);
  }
  if (clip.audio !== undefined && track.kind !== 'audio') {
    return invalid(`A clip on ${track.name} has sound settings, which only sound clips can have`);
  }
  if (clip.duration < 1) {
    return invalid('Clips must be at least one frame long');
  }
  if (clipEnd(clip) > MAX_TIMELINE_FRAMES) {
    return invalid('The timeline would become too long');
  }
  const sourceSpan = sourceUnits(clip, clip.duration, state.sequence.frameRate, facts.rate, 'ceil');
  if (clip.sourceIn + sourceSpan > facts.length) {
    return invalid(`A clip on ${track.name} would run past the end of its media`);
  }
  return ok(undefined);
}

export function checkTimeline(state: SequenceTimeline, media: MediaLookup): Result<void> {
  const tracks = checkTracks(state);
  if (!tracks.ok) {
    return tracks;
  }
  const trackById = new Map(state.tracks.map((track) => [track.id, track]));
  const ids = new Set<string>();
  const byTrack = new Map<string, Clip[]>();
  for (const clip of state.clips) {
    if (ids.has(clip.id)) {
      return invalid('A clip appears twice');
    }
    ids.add(clip.id);
    const valid = checkClip(clip, trackById.get(clip.trackId), state, media);
    if (!valid.ok) {
      return valid;
    }
    const onTrack = byTrack.get(clip.trackId) ?? [];
    onTrack.push(clip);
    byTrack.set(clip.trackId, onTrack);
  }
  for (const clip of state.clips) {
    if (clip.transition !== undefined) {
      const problem = transitionProblem(state, clip, clip.transition, media);
      if (problem !== null) {
        return invalid(problem);
      }
    }
  }
  const textsByTrack = new Map<string, TextItem[]>();
  for (const text of state.texts) {
    const track = trackById.get(text.trackId);
    if (text.sequenceId !== state.sequence.id || track?.kind !== 'video') {
      return invalid('Text must be on a video track of this sequence');
    }
    if (text.start + text.duration > MAX_TIMELINE_FRAMES) {
      return invalid('The text would run past the end of the timeline');
    }
    const onTrack = textsByTrack.get(text.trackId) ?? [];
    onTrack.push(text);
    textsByTrack.set(text.trackId, onTrack);
  }
  for (const [trackId, texts] of textsByTrack) {
    const sorted = [...texts].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      const before = sorted[i - 1];
      const after = sorted[i];
      if (
        before !== undefined &&
        after !== undefined &&
        after.start < before.start + before.duration
      ) {
        return invalid(`Text overlaps other text on ${trackById.get(trackId)?.name ?? 'a track'}`);
      }
    }
  }
  const markerIds = new Set<string>();
  for (const marker of state.markers) {
    if (marker.sequenceId !== state.sequence.id || markerIds.has(marker.id)) {
      return invalid('A marker appears twice or belongs to another sequence');
    }
    markerIds.add(marker.id);
    if (marker.start + marker.duration > MAX_TIMELINE_FRAMES) {
      return invalid('The marker would run past the end of the timeline');
    }
  }
  for (const [trackId, clips] of byTrack) {
    clips.sort((a, b) => a.start - b.start);
    for (let index = 1; index < clips.length; index++) {
      const previous = clips[index - 1];
      const current = clips[index];
      if (previous !== undefined && current !== undefined && clipEnd(previous) > current.start) {
        const name = trackById.get(trackId)?.name ?? 'a track';
        return invalid(`Clips on ${name} would overlap`);
      }
    }
  }
  return ok(undefined);
}

/** Total length of a sequence: the end of its last clip or text. */
export function sequenceDuration(state: SequenceTimeline): Frames {
  const clips = state.clips.reduce((latest, clip) => Math.max(latest, clipEnd(clip)), 0);
  return toFrames(
    state.texts.reduce((latest, text) => Math.max(latest, text.start + text.duration), clips),
  );
}
