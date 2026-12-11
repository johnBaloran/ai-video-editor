/**
 * Choosing footage for recipe slots by content: every analysed shot is scored against what each
 * slot asks for (its note and camera hint), how well it fits, how good it looks, and how it cuts
 * from the previous pick. Each shot is used at most once. Pure, so it's testable and explainable.
 */
import type { Rational } from '../time';
import { cutFlow } from './cut-points';
import type { Direction, FootageAnalysis, Shot } from './shots';

export interface SlotRequest {
  /** Length in sequence frames. */
  readonly duration: number;
  /** The slot's note: "3 · overhead of the pour · steady — tripod or a still hold". */
  readonly note: string;
}

export interface Footage {
  readonly mediaId: string;
  readonly favourite: boolean;
  readonly analysis: FootageAnalysis;
  /** Words known about each shot (description, tags), by the shot's first frame. */
  readonly words: ReadonlyMap<number, string>;
}

export interface SlotMatch {
  readonly mediaId: string;
  /** First source frame to use. */
  readonly sourceIn: number;
  readonly shot: Shot;
  /** Why it was chosen, in a few words. */
  readonly reasons: readonly string[];
}

type Camera = 'steady' | 'slow' | 'fast';

/** The camera a slot asks for, from words in its note. */
export function wantedCamera(note: string): Camera | null {
  const text = note.toLowerCase();
  if (/\b(steady|still|tripod|hold|static)\b/.test(text)) {
    return 'steady';
  }
  if (/\b(fast|quick|whip)\b/.test(text)) {
    return 'fast';
  }
  if (/\b(slow|moving|movement|pan|glide)\b/.test(text)) {
    return 'slow';
  }
  return null;
}

function cameraOf(shot: Shot): Camera {
  return shot.direction === 'still' ? 'steady' : shot.speed < 0.2 ? 'slow' : 'fast';
}

const IGNORED = new Set(
  'a an and the of on in at to with for from shot shots clip slot steady tripod still hold movement slow fast moving or'.split(
    ' ',
  ),
);

/** Content words, loosely stemmed ("pouring" ~ "pour", "cups" ~ "cup"). */
function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2 && !IGNORED.has(word) && !/^\d+$/.test(word))
      .map((word) => word.replace(/(ing|ed|es|s)$/, '')),
  );
}

interface Scored {
  readonly score: number;
  readonly reasons: string[];
}

function score(
  wanted: Camera | null,
  wantedWords: ReadonlySet<string>,
  footage: Footage,
  shot: Shot,
  needed: number,
  previous: Direction | null,
): Scored | null {
  const length = shot.to - shot.from;
  if (length < needed * 0.5) {
    return null; // far too short to carry the slot
  }
  const reasons: string[] = [];
  let total = 0;
  if (length >= needed) {
    total += 2;
  } else {
    total -= 3 * (1 - length / needed);
  }
  if (wanted !== null) {
    if (cameraOf(shot) === wanted) {
      total += 2;
      reasons.push(wanted === 'steady' ? 'steady, as asked' : 'moving, as asked');
    } else {
      total -= 1;
    }
  }
  const words = contentWords(footage.words.get(shot.from) ?? '');
  const shared = [...wantedWords].filter((word) => words.has(word));
  if (shared.length > 0) {
    total += 1.5 * shared.length;
    reasons.push(`matches “${shared.join(', ')}”`);
  }
  total += shot.sharpness - 1.5 * shot.shake - (shot.brightness < 60 ? 0.5 : 0);
  if (footage.favourite) {
    total += 0.5;
    reasons.push('a favourite');
  }
  if (previous !== null) {
    const flow = cutFlow(previous, shot.direction);
    if (flow === 'match') {
      total += 0.7;
      reasons.push('flows from the shot before');
    } else if (flow === 'clash') {
      total -= 1;
    }
  }
  return { score: total, reasons };
}

/** The best unused shot for each slot, in order (null when nothing fits). */
export function matchSlots(
  slots: readonly SlotRequest[],
  footage: readonly Footage[],
  sequenceRate: Rational,
): (SlotMatch | null)[] {
  const used = new Set<string>();
  let previous: Direction | null = null;
  let previousMedia: string | null = null;
  return slots.map((slot) => {
    const wanted = wantedCamera(slot.note);
    const words = contentWords(slot.note);
    let best: { footage: Footage; shot: Shot; scored: Scored; needed: number } | null = null;
    for (const clip of footage) {
      const rate = clip.analysis.rate;
      // Source frames the slot needs at this clip's frame rate.
      const needed = Math.ceil(
        (slot.duration * sequenceRate.den * rate.num) / (sequenceRate.num * rate.den),
      );
      for (const shot of clip.analysis.shots) {
        if (used.has(`${clip.mediaId}:${String(shot.from)}`)) {
          continue;
        }
        const scored = score(wanted, words, clip, shot, needed, previous);
        if (scored === null) {
          continue;
        }
        // A little variety: the same clip twice in a row costs a bit.
        const adjusted = clip.mediaId === previousMedia ? scored.score - 0.3 : scored.score;
        if (best === null || adjusted > best.scored.score) {
          best = { footage: clip, shot, scored: { ...scored, score: adjusted }, needed };
        }
      }
    }
    if (best === null) {
      previous = null;
      previousMedia = null;
      return null;
    }
    used.add(`${best.footage.mediaId}:${String(best.shot.from)}`);
    previous = best.shot.direction;
    previousMedia = best.footage.mediaId;
    // The middle of the shot is usually its best part: centre the slot in it.
    const spare = Math.max(0, best.shot.to - best.shot.from - best.needed);
    return {
      mediaId: best.footage.mediaId,
      sourceIn: best.shot.from + Math.floor(spare / 2),
      shot: best.shot,
      reasons: best.scored.reasons,
    };
  });
}
