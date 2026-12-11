/**
 * Lays a recipe onto music: a new sequence in the recipe's format with the music on
 * A1 (starting on its first beat) and one range marker per slot, snapped to the beat grid. Pure,
 * so the result can be previewed, unit-tested, and applied as one exact, undoable edit.
 */
import { cameraWords } from '../model/recipe';
import { toFrames } from '../brand';
import type { Recipe, RecipeSlot } from '../model/recipe';
import type { Rhythm } from '../model/rhythm';
import type { Clip, Marker, MarkerColour, SequenceTimeline, Track } from '../model/timeline';
import { DEFAULT_TRACKS } from '../model/timeline';
import { convertFrames, microsToFrames } from '../time';
import type { Rational } from '../time';
import type { MediaFacts } from './media-facts';

export interface MusicInput {
  readonly mediaId: string;
  readonly fileName: string;
  readonly facts: MediaFacts;
  /** Null when beats weren't measured or there's no steady beat: slots then use seconds. */
  readonly rhythm: Rhythm | null;
}

export interface PlanInput {
  readonly recipe: Recipe;
  readonly music: MusicInput | null;
  readonly frameRate: Rational;
  readonly createdAt: string;
  /** Makes a fresh id (the number needed depends on the music in loose mode). */
  readonly newId: () => string;
}

const COLOURS: readonly MarkerColour[] = ['sky', 'violet'];

/**
 * Beat positions in sequence frames relative to the first beat, extended past the last measured
 * beat at the median spacing, so slot k + b can always be looked up.
 */
function beatGrid(rhythm: Rhythm, rate: Rational, needed: number): number[] {
  const first = rhythm.beatsUs[0] ?? 0;
  const grid: number[] = rhythm.beatsUs.map((us) => microsToFrames(us - first, rate, 'round'));
  const gaps = grid
    .slice(1)
    .map((frame, i) => frame - (grid[i] ?? 0))
    .sort((a, b) => a - b);
  const step = gaps[Math.floor(gaps.length / 2)] ?? 1;
  while (grid.length < needed + 2) {
    grid.push((grid.at(-1) ?? 0) + step);
  }
  return grid;
}

/** Frame at a (possibly half) beat position on the grid. */
function frameAtBeat(grid: readonly number[], beat: number): number {
  const lower = Math.floor(beat);
  const from = grid[lower] ?? 0;
  const to = grid[lower + 1] ?? from;
  return Math.round(from + (beat - lower) * (to - from));
}

export function planSequence(input: PlanInput): SequenceTimeline {
  const { recipe, music, frameRate } = input;
  const take = input.newId;

  const sequenceId = take();
  const counts = { video: 0, audio: 0 };
  const tracks: Track[] = DEFAULT_TRACKS.map((track) => ({
    id: take(),
    sequenceId,
    kind: track.kind,
    index: counts[track.kind]++,
    name: track.name,
    locked: false,
    hidden: false,
    muted: false,
  }));
  const musicClipId = take();
  const fps = frameRate.num / frameRate.den;

  // Slot boundaries: on the beat grid when the music has a beat, otherwise by seconds.
  const rhythm = music?.rhythm ?? null;
  const onBeats = rhythm !== null && rhythm.bpm !== null && rhythm.beatsUs.length >= 2;
  const secondsOfMusic =
    music === null
      ? null
      : music.facts.length / (music.facts.rate.num / music.facts.rate.den) -
        (onBeats ? (rhythm.beatsUs[0] ?? 0) / 1_000_000 : 0);
  const slots =
    recipe.match === 'loose' && secondsOfMusic !== null
      ? looseSlots(recipe.slots, onBeats ? rhythm.bpm : null, secondsOfMusic)
      : recipe.slots;
  const totalBeats = slots.reduce((sum, slot) => sum + (slot.beats ?? 0), 0);
  const grid = onBeats ? beatGrid(rhythm, frameRate, Math.ceil(totalBeats) + 1) : [];
  const secondsPerBeat = onBeats ? 60 / rhythm.bpm : null;

  const markers: Marker[] = [];
  let beat = 0;
  let frame = 0;
  slots.forEach((slot, index) => {
    let start: number;
    let end: number;
    if (onBeats && slot.beats !== null) {
      start = frameAtBeat(grid, beat);
      beat += slot.beats;
      end = frameAtBeat(grid, beat);
    } else {
      start = frame;
      end = start + Math.max(1, Math.round(slot.seconds * fps));
      // Keep later beat-based slots in step: advance the beat cursor by this slot's length.
      if (secondsPerBeat !== null) {
        beat += slot.seconds / secondsPerBeat;
      }
    }
    frame = Math.max(end, start + 1);
    markers.push({
      id: take(),
      sequenceId,
      start: toFrames(start),
      duration: toFrames(Math.max(1, end - start)),
      // The note says what to put there, and how the camera should move (when known).
      note: [String(index + 1), slot.note, slot.camera === null ? '' : cameraWords(slot.camera)]
        .filter((part) => part !== '')
        .join(' · '),
      colour: COLOURS[index % COLOURS.length] ?? 'sky',
    });
  });
  const total = frame;

  const clips: Clip[] = [];
  const audioTrack = tracks.find((track) => track.kind === 'audio' && track.index === 0);
  if (music !== null && music.facts.hasAudio && audioTrack !== undefined && total > 0) {
    // Start the music on its first beat, so the downbeat lands on frame 0.
    const firstBeatUs = onBeats ? (rhythm.beatsUs[0] ?? 0) : 0;
    const sourceIn = microsToFrames(firstBeatUs, music.facts.rate, 'round');
    const available = convertFrames(
      toFrames(Math.max(0, music.facts.length - sourceIn)),
      music.facts.rate,
      frameRate,
      'floor',
    );
    const duration = Math.min(total, available);
    if (duration >= 1) {
      clips.push({
        id: musicClipId,
        trackId: audioTrack.id,
        mediaId: music.mediaId,
        start: toFrames(0),
        duration: toFrames(duration),
        sourceIn,
        linkId: null,
      });
    }
  }

  return {
    sequence: {
      id: sequenceId,
      name: music === null ? recipe.name : `${recipe.name} — ${music.fileName}`.slice(0, 200),
      frameRate,
      width: recipe.width,
      height: recipe.height,
      sampleRate: 48_000,
      createdAt: input.createdAt,
    },
    tracks,
    clips,
    markers,
    texts: [],
  };
}

const BEATS_PER_BAR = 4;
const MAX_SLOTS = 500;

/**
 * Loose match: the reference's pattern at whole-beat lengths, repeated until the music ends.
 * A cut within a beat of a bar line moves onto it, so cuts follow the song's phrasing. Without a
 * beat, the pattern repeats in seconds. The last slot is cut to the end of the music.
 */
export function looseSlots(
  pattern: readonly RecipeSlot[],
  bpm: number | null,
  musicSeconds: number,
): RecipeSlot[] {
  const out: RecipeSlot[] = [];
  if (pattern.length === 0 || musicSeconds <= 0) {
    return [...pattern];
  }
  if (bpm === null) {
    let used = 0;
    for (let i = 0; used < musicSeconds - 0.25 && out.length < MAX_SLOTS; i++) {
      const slot = pattern[i % pattern.length];
      if (slot === undefined) {
        break;
      }
      const seconds = Math.min(slot.seconds, musicSeconds - used);
      out.push({ ...slot, beats: null, seconds: Number(seconds.toFixed(3)) });
      used += seconds;
    }
    return out;
  }
  const available = Math.floor((musicSeconds * bpm) / 60);
  let at = 0;
  for (let i = 0; at < available && out.length < MAX_SLOTS; i++) {
    const slot = pattern[i % pattern.length];
    if (slot === undefined) {
      break;
    }
    const wanted = Math.max(1, Math.round(slot.beats ?? (slot.seconds * bpm) / 60));
    let end = at + wanted;
    const bar = Math.round(end / BEATS_PER_BAR) * BEATS_PER_BAR;
    if (Math.abs(end - bar) <= 1 && bar > at) {
      end = bar;
    }
    end = Math.min(end, available);
    const beats = end - at;
    out.push({ ...slot, beats, seconds: Number(((beats * 60) / bpm).toFixed(3)) });
    at = end;
  }
  return out;
}
