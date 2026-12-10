/**
 * How a text item looks at a frame, as pure numbers: opacity, offset, scale, how many letters
 * show (typewriter), and where its corners are pinned. The preview and the export's rendered
 * text frames both draw from these.
 */
import type { CornerKey, TextItem } from '../model/timeline';

export interface TextState {
  readonly alpha: number;
  /** Vertical offset as a fraction of the frame height (slide). */
  readonly dy: number;
  readonly scale: number;
  /** Letters shown (typewriter); Infinity = all. */
  readonly letters: number;
}

const easeOut = (t: number): number => 1 - (1 - t) ** 3;
/** Overshoots a little, then settles (pop). */
const easeOutBack = (t: number): number => {
  const c = 1.70158;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
};
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Frames each animation takes, never more than half the item. */
function animationLength(item: TextItem): number {
  return Math.max(1, Math.min(item.animation.frames, Math.floor(item.duration / 2)));
}

export function textState(item: TextItem, frame: number): TextState {
  const length = animationLength(item);
  const intro = clamp01((frame + 1) / length);
  const outro = clamp01((item.duration - frame) / length);
  let alpha = 1;
  let dy = 0;
  let scale = 1;
  let letters = Infinity;
  switch (item.animation.in) {
    case 'none':
      break;
    case 'fade':
      alpha *= easeOut(intro);
      break;
    case 'slide':
      alpha *= easeOut(intro);
      dy += 0.05 * (1 - easeOut(intro));
      break;
    case 'pop':
      alpha *= clamp01(intro * 2);
      scale *= 0.6 + 0.4 * easeOutBack(intro);
      break;
    case 'typewriter':
      letters = Math.ceil(item.content.length * intro);
      break;
  }
  switch (item.animation.out) {
    case 'none':
      break;
    case 'fade':
      alpha *= easeOut(outro);
      break;
    case 'slide':
      alpha *= easeOut(outro);
      dy -= 0.05 * (1 - easeOut(outro));
      break;
    case 'pop':
      alpha *= easeOut(outro);
      scale *= 0.6 + 0.4 * easeOut(outro);
      break;
  }
  return { alpha, dy, scale, letters };
}

export type Corners = CornerKey['corners'];

/** The pinned corners at `frame` (linear between keyframes, held outside them); null = flat. */
export function cornersAt(item: TextItem, frame: number): Corners | null {
  const keys = item.corners;
  if (keys === null) {
    return null;
  }
  const first = keys[0];
  if (first === undefined || frame <= first.frame) {
    return first?.corners ?? null;
  }
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1];
    const b = keys[i];
    if (a !== undefined && b !== undefined && frame < b.frame) {
      const t = (frame - a.frame) / (b.frame - a.frame);
      const mix = (p: Corners[number], q: Corners[number]): Corners[number] => ({
        x: p.x + (q.x - p.x) * t,
        y: p.y + (q.y - p.y) * t,
      });
      return [
        mix(a.corners[0], b.corners[0]),
        mix(a.corners[1], b.corners[1]),
        mix(a.corners[2], b.corners[2]),
        mix(a.corners[3], b.corners[3]),
      ];
    }
  }
  return keys[keys.length - 1]?.corners ?? null;
}

/**
 * Frames at which a text item's picture changes (animation, corner keyframes); between them it
 * holds still — so export renders only the frames that differ.
 */
export function changingFrames(item: TextItem): Set<number> {
  const frames = new Set<number>([0]);
  const length = animationLength(item);
  if (item.animation.in !== 'none') {
    for (let f = 0; f <= length; f++) {
      frames.add(f);
    }
  }
  if (item.animation.out !== 'none') {
    for (let f = Math.max(0, item.duration - length - 1); f < item.duration; f++) {
      frames.add(f);
    }
  }
  if (item.corners !== null && item.corners.length > 1) {
    for (let f = 0; f < item.duration; f++) {
      frames.add(f);
    }
  }
  return frames;
}
