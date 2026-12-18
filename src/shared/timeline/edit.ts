/**
 * Timeline editing as pure functions: (sequence, command) → new sequence. The main process runs
 * these inside the edit engine; the renderer can run the same code for drag previews. Nothing
 * here mutates its input.
 *
 * Ripple rule: a ripple edit shifts later clips on the tracks being edited, plus any track
 * holding a clip linked to one that shifts, so linked picture and sound never drift apart.
 * Other tracks stay put.
 */
import { isNeutralPerson } from '../masks/person';
import {
  framesToPlay,
  isNormalSpeed,
  playedFrames,
  sourceUnits,
  speedFrom,
  speedUntil,
} from './speed';
import {
  transitionProblem,
  withoutBrokenTransitions,
  withoutSpeed,
  withoutTransition,
} from './transitions';
import { isNeutral } from '../colour/grade';
import { audioFrom, audioUntil, isNeutralAudio } from './audio-mix';
import { effectsFrom, effectsUntil } from './effects';
import { toFrames } from '../brand';
import type { TimelineCommand, TimelineCommandOf } from '../commands/timeline-commands';
import { appError } from '../errors';
import type {
  AudioParams,
  Clip,
  Effect,
  Marker,
  SequenceTimeline,
  Speed,
  Track,
  TrackKind,
} from '../model/timeline';
import { err, ok } from '../result';
import type { Result } from '../result';
import { convertFrames } from '../time';
import { checkTimeline, clipEnd } from './invariants';
import type { MediaFacts, MediaLookup } from './media-facts';
import { applyPatch, diffTimeline } from './patch';

/** An edit that can't be made, with a message for the user. Caught at the top level. */
class TimelineEditError extends Error {}

function fail(message: string): never {
  throw new TimelineEditError(message);
}

/** Hands out the command's fresh ids in order, refusing any already in use. */
class IdPool {
  private position = 0;

  constructor(
    private readonly ids: readonly string[],
    private readonly taken: Set<string>,
  ) {}

  take(): string {
    const id = this.ids[this.position];
    this.position++;
    if (id === undefined) {
      return fail('The edit ran out of new ids (send more in newIds)');
    }
    if (this.taken.has(id)) {
      return fail('The edit reused an id that is already in the project');
    }
    this.taken.add(id);
    return id;
  }
}

interface Context {
  readonly state: SequenceTimeline;
  readonly media: MediaLookup;
}

function factsFor(context: Context, mediaId: string): MediaFacts {
  return context.media(mediaId) ?? fail('That media is no longer in the project');
}

function trackFor(context: Context, trackId: string, kind?: TrackKind): Track {
  const track =
    context.state.tracks.find((candidate) => candidate.id === trackId) ??
    fail('That track no longer exists');
  if (kind !== undefined && track.kind !== kind) {
    return fail(`${track.name} is not a ${kind} track`);
  }
  return track;
}

/** The clip with its speed replaced (undefined = normal speed, stored as no field). */
function withSpeed(clip: Clip, speed: Speed | undefined): Clip {
  const base = withoutSpeed(clip);
  return speed === undefined || isNormalSpeed(speed) ? base : { ...base, speed };
}

/** The clip with its effects replaced (undefined = none, stored as no field). */
function withEffects(clip: Clip, effects: readonly Effect[] | undefined): Clip {
  const base = withSpeed({ ...withoutTransition(clip), effects: undefined }, clip.speed);
  const kept = clip.transition === undefined ? base : { ...base, transition: clip.transition };
  return effects === undefined ? kept : { ...kept, effects };
}

/** The clip with its sound mix replaced (undefined = as recorded, stored as no field). */
function withAudio(clip: Clip, audio: AudioParams | undefined): Clip {
  const { transition } = clip;
  const base = withEffects(withoutTransition({ ...clip, audio: undefined }), clip.effects);
  const kept = transition === undefined ? base : { ...base, transition };
  return audio === undefined || isNeutralAudio(audio) ? kept : { ...kept, audio };
}

function requireClips(context: Context, clipIds: readonly string[]): void {
  const known = new Set(context.state.clips.map((clip) => clip.id));
  if (clipIds.some((id) => !known.has(id))) {
    fail('Some of those clips are no longer in the sequence');
  }
}

/** Source units covered by `frames` sequence frames of this clip (rounded down). */
function sourceOffset(context: Context, clip: Clip, frames: number): number {
  const facts = factsFor(context, clip.mediaId);
  return sourceUnits(clip, frames, context.state.sequence.frameRate, facts.rate, 'floor');
}

/** The ids plus every clip linked to one of them. */
function withLinked(clips: readonly Clip[], ids: Iterable<string>): Set<string> {
  const selected = new Set(ids);
  const links = new Set(
    clips.flatMap((clip) => (selected.has(clip.id) && clip.linkId !== null ? [clip.linkId] : [])),
  );
  for (const clip of clips) {
    if (clip.linkId !== null && links.has(clip.linkId)) {
      selected.add(clip.id);
    }
  }
  return selected;
}

/** Moves the clip's head to `newStart` (later than its start), keeping its tail in place. */
function trimHead(context: Context, clip: Clip, newStart: number): Clip {
  const offset = newStart - clip.start;
  const moved = withSpeed(
    {
      ...clip,
      start: toFrames(newStart),
      duration: toFrames(clipEnd(clip) - newStart),
      sourceIn: toFrames(clip.sourceIn + sourceOffset(context, clip, offset)),
    },
    speedFrom(clip.speed, offset),
  );
  // trimHead is used where a clip is cut inside (splits, overwrites): the new head has no fade in.
  return withAudio(
    withEffects(moved, effectsFrom(clip.effects, offset)),
    audioFrom(clip.audio, offset, true),
  );
}

function splitClip(
  context: Context,
  clip: Clip,
  at: number,
  rightId: string,
  rightLinkId: string | null,
): [Clip, Clip] {
  const left = withEffects(
    withSpeed(
      { ...clip, duration: toFrames(at - clip.start) },
      speedUntil(clip.speed, at - clip.start),
    ),
    effectsUntil(clip.effects, at - clip.start),
  );
  const leftMixed = withAudio(left, audioUntil(clip.audio, at - clip.start, true));
  // The right half starts at a fresh cut inside the clip: it has no transition into it.
  const right = trimHead(
    context,
    { ...withoutTransition(clip), id: rightId, linkId: rightLinkId },
    at,
  );
  return [leftMixed, right];
}

/** Gives the right halves of one link group a shared new link id. */
function linkRemapper(pool: IdPool): (linkId: string | null) => string | null {
  const remapped = new Map<string, string>();
  return (linkId) => {
    if (linkId === null) {
      return null;
    }
    const existing = remapped.get(linkId);
    if (existing !== undefined) {
      return existing;
    }
    const fresh = pool.take();
    remapped.set(linkId, fresh);
    return fresh;
  };
}

/** Empties [from, to) on a track: covered clips go, overlapping ones are trimmed or split. */
function clearRange(
  context: Context,
  clips: readonly Clip[],
  trackId: string,
  from: number,
  to: number,
  pool: IdPool,
): Clip[] {
  return clips.flatMap((clip): Clip[] => {
    if (clip.trackId !== trackId || clipEnd(clip) <= from || clip.start >= to) {
      return [clip];
    }
    const coversStart = clip.start < from;
    const coversEnd = clipEnd(clip) > to;
    if (coversStart && coversEnd) {
      // The right-hand piece is a new, unlinked clip (its partners weren't cut).
      const right = trimHead(
        context,
        { ...withoutTransition(clip), id: pool.take(), linkId: null },
        to,
      );
      return [{ ...clip, duration: toFrames(from - clip.start) }, right];
    }
    if (coversStart) {
      return [{ ...clip, duration: toFrames(from - clip.start) }];
    }
    if (coversEnd) {
      return [trimHead(context, clip, to)];
    }
    return [];
  });
}

/**
 * The tracks a ripple from `from` must shift: `initial`, plus any track with a clip linked to a
 * clip that shifts. With `splitting`, clips spanning `from` count too (insert cuts them and
 * shifts their right-hand part).
 */
function rippleTracks(
  clips: readonly Clip[],
  initial: Iterable<string>,
  from: number,
  exclude: ReadonlySet<string> = new Set(),
  splitting = false,
): Set<string> {
  const tracks = new Set(initial);
  const byLink = new Map<string, Clip[]>();
  for (const clip of clips) {
    if (clip.linkId !== null) {
      byLink.set(clip.linkId, [...(byLink.get(clip.linkId) ?? []), clip]);
    }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const clip of clips) {
      if (
        !tracks.has(clip.trackId) ||
        (splitting ? clipEnd(clip) <= from : clip.start < from) ||
        clip.linkId === null ||
        exclude.has(clip.id)
      ) {
        continue;
      }
      for (const partner of byLink.get(clip.linkId) ?? []) {
        if (!tracks.has(partner.trackId)) {
          tracks.add(partner.trackId);
          grew = true;
        }
      }
    }
  }
  return tracks;
}

/** Shifts clips starting at or after `from` on `tracks` by `delta`. */
function shiftClips(
  clips: readonly Clip[],
  tracks: ReadonlySet<string>,
  from: number,
  delta: number,
  exclude: ReadonlySet<string> = new Set(),
): Clip[] {
  return clips.map((clip) => {
    if (!tracks.has(clip.trackId) || clip.start < from || exclude.has(clip.id) || delta === 0) {
      return clip;
    }
    const start = clip.start + delta;
    if (start < 0) {
      return fail('That would push clips before the start of the timeline');
    }
    return { ...clip, start: toFrames(start) };
  });
}

/** Link ids left with a single clip are cleared. */
function normaliseLinks(clips: readonly Clip[]): Clip[] {
  const counts = new Map<string, number>();
  for (const clip of clips) {
    if (clip.linkId !== null) {
      counts.set(clip.linkId, (counts.get(clip.linkId) ?? 0) + 1);
    }
  }
  return clips.map((clip) =>
    clip.linkId !== null && counts.get(clip.linkId) === 1 ? { ...clip, linkId: null } : clip,
  );
}

function tracksOfKind(state: SequenceTimeline, kind: TrackKind): Track[] {
  return state.tracks.filter((track) => track.kind === kind).sort((a, b) => a.index - b.index);
}

// --- commands -------------------------------------------------------------------------------

function addClips(
  context: Context,
  command: TimelineCommandOf<'timeline.addClips'>,
  pool: IdPool,
): Clip[] {
  const sequenceRate = context.state.sequence.frameRate;
  const placements = command.items.map((item) => {
    const facts = factsFor(context, item.mediaId);
    if (facts.reference) {
      return fail(
        "References can't be placed on a timeline — they're for viewing and comparing only",
      );
    }
    if (item.sourceOut <= item.sourceIn) {
      return fail('Choose a source range of at least one frame');
    }
    if (item.sourceOut > facts.length) {
      return fail('The source range runs past the end of the media');
    }
    const duration = convertFrames(
      toFrames(item.sourceOut - item.sourceIn),
      facts.rate,
      sequenceRate,
      'floor',
    );
    if (duration < 1) {
      return fail('That source range is shorter than one frame of the sequence');
    }
    const video =
      item.videoTrackId !== null && facts.hasVideo
        ? trackFor(context, item.videoTrackId, 'video')
        : null;
    const audio =
      item.audioTrackId !== null && facts.hasAudio
        ? trackFor(context, item.audioTrackId, 'audio')
        : null;
    if (video === null && audio === null) {
      return fail('Nothing to place: choose a track for the picture or the sound');
    }
    return { item, duration, tracks: [video, audio].flatMap((track) => track ?? []) };
  });

  let clips = [...context.state.clips];
  const total = placements.reduce((sum, placement) => sum + placement.duration, 0);
  const targets = new Set(placements.flatMap((p) => p.tracks.map((track) => track.id)));

  if (command.mode === 'insert') {
    const tracks = rippleTracks(clips, targets, command.at, new Set(), true);
    const remap = linkRemapper(pool);
    clips = clips.flatMap((clip): Clip[] =>
      tracks.has(clip.trackId) && clip.start < command.at && clipEnd(clip) > command.at
        ? splitClip(context, clip, command.at, pool.take(), remap(clip.linkId))
        : [clip],
    );
    clips = shiftClips(clips, tracks, command.at, total);
  }

  let cursor: number = command.at;
  for (const placement of placements) {
    const linkId = placement.tracks.length > 1 ? pool.take() : null;
    for (const track of placement.tracks) {
      if (command.mode === 'overwrite') {
        clips = clearRange(context, clips, track.id, cursor, cursor + placement.duration, pool);
      }
      clips.push({
        id: pool.take(),
        trackId: track.id,
        mediaId: placement.item.mediaId,
        start: toFrames(cursor),
        duration: toFrames(placement.duration),
        sourceIn: placement.item.sourceIn,
        linkId,
      });
    }
    cursor += placement.duration;
  }
  return clips;
}

function placeClips(
  context: Context,
  command: TimelineCommandOf<'timeline.place'>,
  pool: IdPool,
): Clip[] {
  let clips = [...context.state.clips];
  for (const placement of command.placements) {
    const facts = factsFor(context, placement.mediaId);
    if (facts.reference) {
      return fail(
        "References can't be placed on a timeline — they're for viewing and comparing only",
      );
    }
    const track = trackFor(context, placement.trackId);
    if (track.kind === 'video' ? !facts.hasVideo : !facts.hasAudio) {
      return fail(`That clip has no ${track.kind} for ${track.name}`);
    }
    const end = placement.at + placement.duration;
    clips = clearRange(context, clips, track.id, placement.at, end, pool);
    clips.push({
      id: pool.take(),
      trackId: track.id,
      mediaId: placement.mediaId,
      start: placement.at,
      duration: placement.duration,
      sourceIn: placement.sourceIn,
      linkId: null,
      ...(placement.transform === undefined ? {} : { transform: placement.transform }),
    });
  }
  return clips;
}

/** A clip with its optional look fields replaced (undefined = absent, never stored as a value). */
function withLook(
  clip: Clip,
  look: {
    readonly transform: Clip['transform'];
    readonly colour: Clip['colour'];
    readonly opacity: Clip['opacity'];
  },
): Clip {
  return {
    id: clip.id,
    trackId: clip.trackId,
    mediaId: clip.mediaId,
    start: clip.start,
    duration: clip.duration,
    sourceIn: clip.sourceIn,
    linkId: clip.linkId,
    ...(look.transform === undefined ? {} : { transform: look.transform }),
    ...(look.colour === undefined ? {} : { colour: look.colour }),
    ...(look.opacity === undefined ? {} : { opacity: look.opacity }),
    ...(clip.transition === undefined ? {} : { transition: clip.transition }),
    ...(clip.speed === undefined ? {} : { speed: clip.speed }),
    ...(clip.effects === undefined ? {} : { effects: clip.effects }),
    ...(clip.audio === undefined ? {} : { audio: clip.audio }),
    ...(clip.person === undefined ? {} : { person: clip.person }),
  };
}

function transformClips(context: Context, command: TimelineCommandOf<'clip.transform'>): Clip[] {
  requireClips(context, command.clipIds);
  const ids = new Set(command.clipIds);
  // null = back to fitted and centred, like a clip that was never transformed.
  return context.state.clips.map((clip) =>
    ids.has(clip.id)
      ? withLook(clip, {
          transform: command.transform ?? undefined,
          colour: clip.colour,
          opacity: clip.opacity,
        })
      : clip,
  );
}

function setTransitions(context: Context, command: TimelineCommandOf<'clip.transition'>): Clip[] {
  requireClips(
    context,
    command.items.map((item) => item.clipId),
  );
  const wanted = new Map(command.items.map((item) => [item.clipId, item.transition]));
  return context.state.clips.map((clip) => {
    if (!wanted.has(clip.id)) {
      return clip;
    }
    const transition = wanted.get(clip.id) ?? null;
    if (transition === null) {
      return withoutTransition(clip);
    }
    const problem = transitionProblem(context.state, clip, transition, context.media);
    if (problem !== null) {
      throw new TimelineEditError(problem);
    }
    return { ...clip, transition };
  });
}

function retimeClips(context: Context, command: TimelineCommandOf<'clip.speed'>): Clip[] {
  requireClips(context, command.clipIds);
  const ids = new Set(command.clipIds);
  const speed = command.speed ?? undefined;
  return context.state.clips.map((clip) => {
    if (!ids.has(clip.id)) {
      return clip;
    }
    // Same footage, new length: the source the clip plays now, at the new speed.
    const duration = command.keepSource
      ? framesToPlay(speed, playedFrames(clip.speed, clip.duration))
      : clip.duration;
    return withSpeed({ ...clip, duration }, speedUntil(speed, duration));
  });
}

function setEffects(context: Context, command: TimelineCommandOf<'clip.effects'>): Clip[] {
  requireClips(context, [command.clipId]);
  return context.state.clips.map((clip) => {
    if (clip.id !== command.clipId) {
      return clip;
    }
    // Kept in time order; any that would start past the clip's end are refused.
    const effects =
      command.effects === null ? undefined : [...command.effects].sort((a, b) => a.at - b.at);
    if (effects?.some((effect) => effect.at >= clip.duration) === true) {
      return fail('Effects must start inside the clip');
    }
    return withEffects(clip, effects);
  });
}

function maskClips(context: Context, command: TimelineCommandOf<'clip.person'>): Clip[] {
  requireClips(context, command.clipIds);
  const ids = new Set(command.clipIds);
  const videoTracks = new Set(
    context.state.tracks.filter((track) => track.kind === 'video').map((track) => track.id),
  );
  return context.state.clips.map((clip) => {
    if (!ids.has(clip.id)) {
      return clip;
    }
    if (!videoTracks.has(clip.trackId)) {
      return fail('Person masks are for clips on video tracks');
    }
    const without = withoutTransition({ ...clip, person: undefined });
    const base =
      clip.transition === undefined ? without : { ...without, transition: clip.transition };
    const person = command.person;
    return person === null || isNeutralPerson(person) ? base : { ...base, person };
  });
}

function mixClips(context: Context, command: TimelineCommandOf<'clip.audio'>): Clip[] {
  requireClips(context, command.clipIds);
  const ids = new Set(command.clipIds);
  const audioTracks = new Set(
    context.state.tracks.filter((track) => track.kind === 'audio').map((track) => track.id),
  );
  return context.state.clips.map((clip) => {
    if (!ids.has(clip.id)) {
      return clip;
    }
    if (!audioTracks.has(clip.trackId)) {
      return fail('Sound settings are for clips on audio tracks');
    }
    return withAudio(clip, command.audio ?? undefined);
  });
}

/** Moves the cut at a clip's edge: trims both sides of it by the same amount, without ripple. */
function rollCut(context: Context, command: TimelineCommandOf<'timeline.roll'>): Clip[] {
  requireClips(context, [command.clipId]);
  const clip = context.state.clips.find((candidate) => candidate.id === command.clipId);
  const cut =
    clip === undefined ? 0 : command.edge === 'start' ? clip.start : clip.start + clip.duration;
  const sameTrack = (other: Clip): boolean => other.trackId === clip?.trackId;
  const left = context.state.clips.find(
    (other) => sameTrack(other) && other.start + other.duration === cut,
  );
  const right = context.state.clips.find((other) => sameTrack(other) && other.start === cut);
  if (left === undefined || right === undefined) {
    return fail('Rolling needs two clips butted together at that edit point');
  }
  if (command.delta === 0) {
    return [...context.state.clips];
  }
  const trim = (state: SequenceTimeline, clipId: string, edge: 'start' | 'end'): Clip[] =>
    trimClip(
      { ...context, state },
      {
        type: 'timeline.trim',
        sequenceId: command.sequenceId,
        clipId,
        edge,
        delta: command.delta,
        ripple: false,
      },
    );
  // Shorten first, then lengthen into the space freed, so the two never overlap.
  const [first, firstEdge, second, secondEdge] =
    command.delta > 0
      ? ([right, 'start', left, 'end'] as const)
      : ([left, 'end', right, 'start'] as const);
  const shortened = trim(context.state, first.id, firstEdge);
  return trim({ ...context.state, clips: shortened }, second.id, secondEdge);
}

/** Plays a different part of the media in the same place: shifts the source of a clip group. */
function slipClips(context: Context, command: TimelineCommandOf<'timeline.slip'>): Clip[] {
  requireClips(context, [command.clipId]);
  const group = withLinked(context.state.clips, [command.clipId]);
  return context.state.clips.map((clip) => {
    if (!group.has(clip.id)) {
      return clip;
    }
    const sourceIn = clip.sourceIn + sourceOffset(context, clip, command.delta);
    if (sourceIn < 0) {
      return fail("There's no more footage before this clip's start");
    }
    return { ...clip, sourceIn: toFrames(sourceIn) };
  });
}

function fadeClips(context: Context, command: TimelineCommandOf<'clip.opacity'>): Clip[] {
  requireClips(context, command.clipIds);
  const ids = new Set(command.clipIds);
  // null (or fully opaque) = no opacity stored.
  const opacity = command.opacity === null || command.opacity === 1 ? undefined : command.opacity;
  return context.state.clips.map((clip) =>
    ids.has(clip.id)
      ? withLook(clip, { transform: clip.transform, colour: clip.colour, opacity })
      : clip,
  );
}

function gradeClips(context: Context, command: TimelineCommandOf<'clip.colour'>): Clip[] {
  requireClips(context, command.clipIds);
  const ids = new Set(command.clipIds);
  // null (or a neutral grade) = ungraded.
  const colour = command.colour === null || isNeutral(command.colour) ? undefined : command.colour;
  return context.state.clips.map((clip) =>
    ids.has(clip.id)
      ? withLook(clip, { transform: clip.transform, colour, opacity: clip.opacity })
      : clip,
  );
}

function moveClips(
  context: Context,
  command: TimelineCommandOf<'timeline.move'>,
  pool: IdPool,
): Clip[] {
  requireClips(context, command.clipIds);
  const { clips } = context.state;
  const selected = withLinked(clips, command.clipIds);
  const moved = clips
    .filter((clip) => selected.has(clip.id))
    .map((clip): Clip => {
      const track = trackFor(context, clip.trackId);
      const destination = tracksOfKind(context.state, track.kind)[
        track.index + command.trackOffset[track.kind]
      ];
      if (destination === undefined) {
        return fail(`There's no ${track.kind} track to move to`);
      }
      const start = clip.start + command.delta;
      if (start < 0) {
        return fail("Clips can't move before the start of the timeline");
      }
      return { ...clip, trackId: destination.id, start: toFrames(start) };
    });
  let rest = clips.filter((clip) => !selected.has(clip.id));
  for (const clip of moved) {
    rest = clearRange(context, rest, clip.trackId, clip.start, clipEnd(clip), pool);
  }
  return [...rest, ...moved];
}

function trimClip(context: Context, command: TimelineCommandOf<'timeline.trim'>): Clip[] {
  requireClips(context, [command.clipId]);
  const { clips } = context.state;
  const group = withLinked(clips, [command.clipId]);
  const members = clips.filter((clip) => group.has(clip.id));
  const rippleFrom = Math.min(...members.map(clipEnd));
  const { delta } = command;

  const trimmed = new Map(
    members.map((clip): [string, Clip] => {
      if (command.edge === 'end') {
        const duration = clip.duration + delta;
        if (duration < 1) {
          return fail('A clip must be at least one frame long');
        }
        return [
          clip.id,
          withAudio(
            withEffects(
              withSpeed(
                { ...clip, duration: toFrames(duration) },
                speedUntil(clip.speed, duration),
              ),
              effectsUntil(clip.effects, duration),
            ),
            audioUntil(clip.audio, duration, false),
          ),
        ];
      }
      const sourceIn = clip.sourceIn + sourceOffset(context, clip, delta);
      if (sourceIn < 0) {
        return fail("There's no more source media before the start of this clip");
      }
      const duration = clip.duration - delta;
      if (duration < 1) {
        return fail('A clip must be at least one frame long');
      }
      const start = command.ripple ? clip.start : clip.start + delta;
      if (start < 0) {
        return fail("Clips can't start before the start of the timeline");
      }
      const retimed = withSpeed(
        {
          ...clip,
          start: toFrames(start),
          duration: toFrames(duration),
          sourceIn: toFrames(sourceIn),
        },
        speedFrom(clip.speed, delta),
      );
      return [
        clip.id,
        withAudio(
          withEffects(retimed, effectsFrom(clip.effects, delta)),
          audioFrom(clip.audio, delta, false),
        ),
      ];
    }),
  );
  const next = clips.map((clip) => trimmed.get(clip.id) ?? clip);
  if (!command.ripple) {
    return next;
  }
  const shift = command.edge === 'end' ? delta : 0 - delta;
  const tracks = rippleTracks(
    next,
    members.map((clip) => clip.trackId),
    rippleFrom,
    group,
  );
  return shiftClips(next, tracks, rippleFrom, shift, group);
}

function splitClips(
  context: Context,
  command: TimelineCommandOf<'timeline.split'>,
  pool: IdPool,
): Clip[] {
  requireClips(context, command.clipIds);
  const { clips } = context.state;
  const spans = (clip: Clip): boolean => clip.start < command.at && clipEnd(clip) > command.at;
  const named = new Set(command.clipIds);
  if (clips.some((clip) => named.has(clip.id) && !spans(clip))) {
    return fail('Move the playhead inside the clip to split it');
  }
  const alone = command.linked === false;
  const group = alone ? named : withLinked(clips, command.clipIds);
  const remap = linkRemapper(pool);
  return clips.flatMap((clip): Clip[] =>
    group.has(clip.id) && spans(clip)
      ? splitClip(context, clip, command.at, pool.take(), alone ? null : remap(clip.linkId))
      : [clip],
  );
}

interface Interval {
  readonly start: number;
  readonly end: number;
}

function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const interval of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && interval.start <= last.end) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, interval.end) };
    } else {
      merged.push(interval);
    }
  }
  return merged;
}

/**
 * Removes ranges from a clip (and its linked clips), closing each gap: split at each range's
 * end and start, then ripple-delete what's between — last range first, so earlier positions
 * still hold.
 */
function cutRanges(
  context: Context,
  command: TimelineCommandOf<'timeline.cutRanges'>,
  ids: IdPool,
): Clip[] {
  requireClips(context, [command.clipId]);
  const clip = context.state.clips.find((candidate) => candidate.id === command.clipId);
  if (clip === undefined) {
    return fail('That clip is no longer in the sequence');
  }
  const ranges = [...command.ranges].sort((a, b) => a.start - b.start);
  if (
    ranges.some(
      (range, i) =>
        range.start < clip.start ||
        range.end > clipEnd(clip) ||
        (i > 0 && range.start < (ranges[i - 1]?.end ?? 0)),
    )
  ) {
    return fail('The ranges must be inside the clip and not overlap');
  }
  if (ranges.reduce((sum, range) => sum + range.end - range.start, 0) >= clip.duration) {
    return fail('That would remove the whole clip');
  }
  let state = context.state;
  const pieceAt = (frame: number): Clip | undefined =>
    state.clips.find(
      (candidate) =>
        candidate.trackId === clip.trackId &&
        candidate.start <= frame &&
        clipEnd(candidate) > frame,
    );
  const split = (at: number, piece: Clip): void => {
    state = withClips(
      state,
      splitClips(
        { ...context, state },
        {
          type: 'timeline.split',
          sequenceId: command.sequenceId,
          at: toFrames(at),
          clipIds: [piece.id],
          newIds: [],
        },
        ids,
      ),
    );
  };
  for (const range of ranges.reverse()) {
    const atEnd = pieceAt(range.start);
    if (atEnd !== undefined && range.end < clipEnd(atEnd)) {
      split(range.end, atEnd);
    }
    const atStart = pieceAt(range.start);
    if (atStart !== undefined && range.start > atStart.start) {
      split(range.start, atStart);
    }
    const middle = pieceAt(range.start);
    if (middle === undefined) {
      return fail('Couldn’t find the part of the clip to remove');
    }
    state = withClips(
      state,
      deleteClips(
        { ...context, state },
        {
          type: 'timeline.delete',
          sequenceId: command.sequenceId,
          clipIds: [middle.id],
          ripple: true,
        },
      ),
    );
  }
  return [...state.clips];
}

function deleteClips(context: Context, command: TimelineCommandOf<'timeline.delete'>): Clip[] {
  requireClips(context, command.clipIds);
  const { clips } = context.state;
  const selected = withLinked(clips, command.clipIds);
  const removed = clips.filter((clip) => selected.has(clip.id));
  const rest = clips.filter((clip) => !selected.has(clip.id));
  if (!command.ripple) {
    return rest;
  }
  const gaps = mergeIntervals(removed.map((clip) => ({ start: clip.start, end: clipEnd(clip) })));
  const from = Math.min(...removed.map((clip) => clip.start));
  const tracks = rippleTracks(
    rest,
    removed.map((clip) => clip.trackId),
    from,
  );
  return rest.map((clip) => {
    if (!tracks.has(clip.trackId)) {
      return clip;
    }
    if (gaps.some((gap) => clip.start < gap.end && clipEnd(clip) > gap.start)) {
      const track = trackFor(context, clip.trackId);
      return fail(`Can't close the gap: ${track.name} has a clip in the way`);
    }
    const shift = gaps
      .filter((gap) => gap.end <= clip.start)
      .reduce((sum, gap) => sum + gap.end - gap.start, 0);
    return shift === 0 ? clip : { ...clip, start: toFrames(clip.start - shift) };
  });
}

function setLink(context: Context, command: TimelineCommandOf<'timeline.setLink'>): Clip[] {
  requireClips(context, command.clipIds);
  const named = new Set(command.clipIds);
  const { linkId } = command;
  if (linkId !== null) {
    if (named.size < 2) {
      return fail('Select at least two clips to link');
    }
    if (context.state.clips.some((clip) => clip.linkId === linkId && !named.has(clip.id))) {
      return fail('That link id is already in use');
    }
  }
  return context.state.clips.map((clip) => (named.has(clip.id) ? { ...clip, linkId } : clip));
}

function addTrack(context: Context, command: TimelineCommandOf<'track.add'>): Track[] {
  const { tracks } = context.state;
  if (tracks.some((track) => track.id === command.trackId)) {
    return fail('That track already exists');
  }
  const count = tracks.filter((track) => track.kind === command.kind).length;
  if (command.index > count) {
    return fail(`There are only ${String(count)} ${command.kind} tracks`);
  }
  const shifted = tracks.map((track) =>
    track.kind === command.kind && track.index >= command.index
      ? { ...track, index: track.index + 1 }
      : track,
  );
  return [
    ...shifted,
    {
      id: command.trackId,
      sequenceId: context.state.sequence.id,
      kind: command.kind,
      index: command.index,
      name: command.name,
      locked: false,
      hidden: false,
      muted: false,
    },
  ];
}

function removeTrack(
  context: Context,
  command: TimelineCommandOf<'track.remove'>,
): SequenceTimeline {
  const removed = trackFor(context, command.trackId);
  const { tracks, clips } = context.state;
  if (tracks.filter((track) => track.kind === removed.kind).length <= 1) {
    return fail(`A sequence needs at least one ${removed.kind} track`);
  }
  return {
    sequence: context.state.sequence,
    tracks: tracks
      .filter((track) => track.id !== removed.id)
      .map((track) =>
        track.kind === removed.kind && track.index > removed.index
          ? { ...track, index: track.index - 1 }
          : track,
      ),
    clips: clips.filter((clip) => clip.trackId !== removed.id),
    markers: context.state.markers,
    // Text on the removed track goes with it.
    texts: context.state.texts.filter((text) => text.trackId !== removed.id),
  };
}

function updateTrack(context: Context, command: TimelineCommandOf<'track.update'>): Track[] {
  trackFor(context, command.trackId);
  return context.state.tracks.map((track) =>
    track.id === command.trackId
      ? {
          ...track,
          name: command.name ?? track.name,
          locked: command.locked ?? track.locked,
          hidden: command.hidden ?? track.hidden,
          muted: command.muted ?? track.muted,
        }
      : track,
  );
}

function addMarker(context: Context, command: TimelineCommandOf<'marker.add'>): Marker[] {
  if (takenIds(context.state).has(command.markerId)) {
    return fail('That marker already exists');
  }
  return [
    ...context.state.markers,
    {
      id: command.markerId,
      sequenceId: context.state.sequence.id,
      start: command.start,
      duration: command.duration,
      note: command.note,
      colour: command.colour,
    },
  ];
}

function updateMarker(context: Context, command: TimelineCommandOf<'marker.update'>): Marker[] {
  if (!context.state.markers.some((marker) => marker.id === command.markerId)) {
    return fail('That marker no longer exists');
  }
  return context.state.markers.map((marker) =>
    marker.id === command.markerId
      ? {
          ...marker,
          start: command.start ?? marker.start,
          duration: command.duration ?? marker.duration,
          note: command.note ?? marker.note,
          colour: command.colour ?? marker.colour,
        }
      : marker,
  );
}

function removeMarkers(context: Context, command: TimelineCommandOf<'marker.remove'>): Marker[] {
  const ids = new Set(command.markerIds);
  if ([...ids].some((id) => !context.state.markers.some((marker) => marker.id === id))) {
    return fail('Some of those markers no longer exist');
  }
  return context.state.markers.filter((marker) => !ids.has(marker.id));
}

function takenIds(state: SequenceTimeline): Set<string> {
  return new Set([
    ...state.tracks.map((track) => track.id),
    ...state.clips.map((clip) => clip.id),
    ...state.clips.flatMap((clip) => (clip.linkId === null ? [] : [clip.linkId])),
    ...state.markers.map((marker) => marker.id),
    ...state.texts.map((text) => text.id),
  ]);
}

function withClips(state: SequenceTimeline, clips: readonly Clip[]): SequenceTimeline {
  return {
    sequence: state.sequence,
    tracks: state.tracks,
    clips: normaliseLinks(clips),
    markers: state.markers,
    texts: state.texts,
  };
}

function run(context: Context, command: TimelineCommand): SequenceTimeline {
  const { state } = context;
  const pool = (ids: readonly string[]): IdPool => new IdPool(ids, takenIds(state));
  switch (command.type) {
    case 'timeline.addClips':
      return withClips(state, addClips(context, command, pool(command.newIds)));
    case 'timeline.place':
      return withClips(state, placeClips(context, command, pool(command.newIds)));
    case 'clip.transform':
      return withClips(state, transformClips(context, command));
    case 'clip.colour':
      return withClips(state, gradeClips(context, command));
    case 'clip.opacity':
      return withClips(state, fadeClips(context, command));
    case 'clip.transition':
      return withClips(state, setTransitions(context, command));
    case 'clip.speed':
      return withClips(state, retimeClips(context, command));
    case 'clip.effects':
      return withClips(state, setEffects(context, command));
    case 'clip.audio':
      return withClips(state, mixClips(context, command));
    case 'clip.person':
      return withClips(state, maskClips(context, command));
    case 'timeline.move':
      return withClips(state, moveClips(context, command, pool(command.newIds)));
    case 'timeline.trim':
      return withClips(state, trimClip(context, command));
    case 'timeline.roll':
      return withClips(state, rollCut(context, command));
    case 'text.add': {
      const taken = takenIds(state);
      if (command.items.some((item) => taken.has(item.id))) {
        return fail('A new text reused an id');
      }
      return { ...state, texts: [...state.texts, ...command.items] };
    }
    case 'text.update':
      if (!state.texts.some((text) => text.id === command.item.id)) {
        return fail('That text is no longer in the sequence');
      }
      return {
        ...state,
        texts: state.texts.map((text) => (text.id === command.item.id ? command.item : text)),
      };
    case 'text.remove': {
      const ids = new Set(command.textIds);
      if (!command.textIds.every((id) => state.texts.some((text) => text.id === id))) {
        return fail('Some of that text is no longer in the sequence');
      }
      return { ...state, texts: state.texts.filter((text) => !ids.has(text.id)) };
    }
    case 'timeline.slip':
      return withClips(state, slipClips(context, command));
    case 'timeline.split':
      return withClips(state, splitClips(context, command, pool(command.newIds)));
    case 'timeline.delete':
      return withClips(state, deleteClips(context, command));
    case 'timeline.cutRanges':
      return withClips(state, cutRanges(context, command, pool(command.newIds)));
    case 'timeline.setLink':
      return withClips(state, setLink(context, command));
    case 'track.add':
      return { ...state, tracks: addTrack(context, command) };
    case 'track.remove': {
      const next = removeTrack(context, command);
      return withClips(next, next.clips);
    }
    case 'track.update':
      return { ...state, tracks: updateTrack(context, command) };
    case 'marker.add':
      return { ...state, markers: addMarker(context, command) };
    case 'marker.update':
      return { ...state, markers: updateMarker(context, command) };
    case 'marker.remove':
      return { ...state, markers: removeMarkers(context, command) };
    case 'timeline.restore':
      return applyPatch(state, command.patch);
  }
}

/** Locked tracks reject every change to their clips, and can't be removed. */
function checkLocks(before: SequenceTimeline, after: SequenceTimeline): void {
  const locked = (state: SequenceTimeline): Map<string, string> =>
    new Map(state.tracks.flatMap((track) => (track.locked ? [[track.id, track.name]] : [])));
  const lockedBefore = locked(before);
  const lockedAfter = locked(after);
  const previous = new Map(before.clips.map((clip) => [clip.id, clip]));
  const patch = diffTimeline(before, after);
  const touched = [
    ...patch.clips.upsert.flatMap((clip) => {
      const old = previous.get(clip.id);
      return old === undefined ? [clip.trackId] : [clip.trackId, old.trackId];
    }),
    ...patch.clips.remove.flatMap((id) => {
      const old = previous.get(id);
      return old === undefined ? [] : [old.trackId];
    }),
  ];
  for (const trackId of touched) {
    const name = lockedBefore.get(trackId) ?? lockedAfter.get(trackId);
    if (name !== undefined) {
      fail(`${name} is locked`);
    }
  }
  for (const trackId of patch.tracks.remove) {
    const name = lockedBefore.get(trackId);
    if (name !== undefined) {
      fail(`${name} is locked`);
    }
  }
}

/**
 * Applies a timeline command to one sequence. Fails (without throwing) when the edit isn't
 * possible or its result would break an invariant.
 */
export function applyTimelineCommand(
  state: SequenceTimeline,
  command: TimelineCommand,
  media: MediaLookup,
): Result<SequenceTimeline> {
  try {
    // Edits that move or trim clips drop transitions that can no longer play (a restore puts
    // back an exact earlier state, which the checks below verify instead).
    const edited = run({ state, media }, command);
    const after =
      command.type === 'timeline.restore' ? edited : withoutBrokenTransitions(edited, media);
    checkLocks(state, after);
    const valid = checkTimeline(after, media);
    return valid.ok ? ok(after) : valid;
  } catch (caught) {
    if (caught instanceof TimelineEditError) {
      return err(appError('VALIDATION', caught.message));
    }
    throw caught;
  }
}
