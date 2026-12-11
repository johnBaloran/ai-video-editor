/**
 * Suggested cut points in a clip, from footage analysis (covered lens, fastest camera move) and
 * body pose (top of a jump, hands at their highest), and whether two shots cut together smoothly
 * by the way their pictures move.
 */
import type { PoseMoment } from '../masks/pose';
import type { Direction, FootageAnalysis, Shot } from './shots';

export const CUT_POINT_KINDS = ['lensCovered', 'fastestMove', 'jumpTop', 'handsHighest'] as const;
export type CutPointKind = (typeof CUT_POINT_KINDS)[number];

export interface CutPoint {
  /** Source frame. */
  readonly frame: number;
  readonly kind: CutPointKind;
}

export const CUT_POINT_LABELS: Readonly<Record<CutPointKind, string>> = {
  lensCovered: 'Lens covered',
  fastestMove: 'Fastest move',
  jumpTop: 'Top of jump',
  handsHighest: 'Hands up',
};

export const CUT_POINT_HINTS: Readonly<Record<CutPointKind, string>> = {
  lensCovered: 'The lens is covered here — a hidden cut point',
  fastestMove: 'The camera moves fastest here — cut on the action',
  jumpTop: 'The person is at the top of a jump — cut on the action',
  handsHighest: 'The hands are at their highest — cut on the action',
};

/** Every suggested cut point, in time order (pose moments only when masks were made). */
export function cutPoints(
  analysis: FootageAnalysis | null,
  pose: readonly PoseMoment[],
): CutPoint[] {
  const points: CutPoint[] = [
    ...(analysis?.wipes ?? []).map((wipe) => ({ frame: wipe.frame, kind: 'lensCovered' as const })),
    ...(analysis?.shots ?? []).flatMap((shot) =>
      shot.motionPeak === null ? [] : [{ frame: shot.motionPeak, kind: 'fastestMove' as const }],
    ),
    ...pose.map((moment) => ({ frame: moment.frame, kind: moment.kind })),
  ];
  return points.sort((a, b) =>
    a.frame === b.frame ? a.kind.localeCompare(b.kind) : a.frame - b.frame,
  );
}

/** The shot a source frame falls in (the last one if it's past the end). */
export function shotAt(analysis: FootageAnalysis, frame: number): Shot | undefined {
  return (
    analysis.shots.find((shot) => frame >= shot.from && frame < shot.to) ??
    analysis.shots[analysis.shots.length - 1]
  );
}

export type CutFlow = 'match' | 'clash' | 'neutral';

const OPPOSITE: Readonly<Record<Direction, Direction>> = {
  still: 'still',
  left: 'right',
  right: 'left',
  up: 'down',
  down: 'up',
};

/**
 * How a cut from a shot moving `out` into one moving `into` feels: the same way carries the eye
 * across the cut; opposite ways jar; a still shot on either side is neutral.
 */
export function cutFlow(out: Direction, into: Direction): CutFlow {
  if (out === 'still' || into === 'still') {
    return 'neutral';
  }
  return out === into ? 'match' : OPPOSITE[out] === into ? 'clash' : 'neutral';
}
