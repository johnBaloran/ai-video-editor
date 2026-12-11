/**
 * Per-frame measurements of footage from small greyscale frames (160×90): brightness, sharpness,
 * camera movement between frames, and how much the picture changed once that movement is allowed
 * for. Pure maths, so it runs in main and in tests alike.
 */

export const STATS_WIDTH = 160;
export const STATS_HEIGHT = 90;

/** Movement search: ±this many pixels at half size (80×45), then refined at full size. */
const SEARCH = 6;
/** Mean difference (0–255) left after the best shift above which frames don't match at all. */
const NOT_MOVEMENT = 20;

export interface FrameStats {
  /** Mean luma 0–255. */
  readonly brightness: number;
  /** Mean absolute Laplacian: higher is sharper (blur and darkness both lower it). */
  readonly sharpness: number;
  /** Camera movement since the previous frame, as fractions of the frame (+x: picture moves right). */
  readonly dx: number;
  readonly dy: number;
  /** Mean absolute difference (0–255) after allowing for the movement: big at cuts. */
  readonly change: number;
}

function half(frame: Uint8Array, width: number, height: number): Uint8Array {
  const w = width >> 1;
  const h = height >> 1;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = 2 * y * width + 2 * x;
      out[y * w + x] =
        ((frame[i] ?? 0) +
          (frame[i + 1] ?? 0) +
          (frame[i + width] ?? 0) +
          (frame[i + width + 1] ?? 0)) >>
        2;
    }
  }
  return out;
}

/** Mean absolute difference of `current` against `previous` shifted by (sx, sy), over the overlap. */
function difference(
  previous: Uint8Array,
  current: Uint8Array,
  width: number,
  height: number,
  sx: number,
  sy: number,
  step: number,
): number {
  // The picture moved by (sx, sy): current(x, y) ≈ previous(x - sx, y - sy).
  const margin = SEARCH * 2 + 2;
  let sum = 0;
  let n = 0;
  for (let y = margin; y < height - margin; y += step) {
    for (let x = margin; x < width - margin; x += step) {
      sum += Math.abs((current[y * width + x] ?? 0) - (previous[(y - sy) * width + (x - sx)] ?? 0));
      n++;
    }
  }
  return n === 0 ? 0 : sum / n;
}

/** The shift that best lines up two frames: coarse at half size, then ±1 at full size. */
function movement(
  previous: Uint8Array,
  current: Uint8Array,
  width: number,
  height: number,
): { sx: number; sy: number; change: number } {
  const w = width >> 1;
  const h = height >> 1;
  const a = half(previous, width, height);
  const b = half(current, width, height);
  let best = { sx: 0, sy: 0, d: difference(a, b, w, h, 0, 0, 1) };
  for (let sy = -SEARCH; sy <= SEARCH; sy++) {
    for (let sx = -SEARCH; sx <= SEARCH; sx++) {
      const d = difference(a, b, w, h, sx, sy, 1);
      // Prefer smaller shifts on ties (a flat picture shouldn't seem to move).
      if (d < best.d - 1e-9) {
        best = { sx, sy, d };
      }
    }
  }
  let fine = { sx: best.sx * 2, sy: best.sy * 2, d: Number.POSITIVE_INFINITY };
  for (let sy = best.sy * 2 - 1; sy <= best.sy * 2 + 1; sy++) {
    for (let sx = best.sx * 2 - 1; sx <= best.sx * 2 + 1; sx++) {
      const d = difference(previous, current, width, height, sx, sy, 1);
      if (
        d < fine.d - 1e-9 ||
        (Math.abs(d - fine.d) < 1e-9 &&
          Math.abs(sx) + Math.abs(sy) < Math.abs(fine.sx) + Math.abs(fine.sy))
      ) {
        fine = { sx, sy, d };
      }
    }
  }
  // A big leftover difference means a cut or the lens being covered: no camera movement.
  if (fine.d > NOT_MOVEMENT) {
    return { sx: 0, sy: 0, change: fine.d };
  }
  // A whole-pixel shift must line up far better than no shift; otherwise it's noise.
  const still = difference(previous, current, width, height, 0, 0, 1);
  if ((fine.sx !== 0 || fine.sy !== 0) && fine.d > still * 0.5) {
    return { sx: 0, sy: 0, change: fine.d };
  }
  // Slow pans move less than a pixel a frame: refine to a fraction of a pixel by fitting a
  // parabola through the match on either side of the best shift.
  const at = (sx: number, sy: number): number =>
    difference(previous, current, width, height, sx, sy, 1);
  const subpixel = (minus: number, centre: number, plus: number): number => {
    const curve = minus - 2 * centre + plus;
    // A perfect match needs no refining (and a flat curve says nothing).
    const offset =
      centre <= 1e-9 || curve <= 1e-6
        ? 0
        : Math.max(-0.5, Math.min(0.5, (minus - plus) / (2 * curve)));
    return Math.round(offset * 100) / 100 + 0; // hundredths of a pixel (+0: no negative zero)
  };
  const centre = fine.d;
  const ox = subpixel(at(fine.sx - 1, fine.sy), centre, at(fine.sx + 1, fine.sy));
  const oy = subpixel(at(fine.sx, fine.sy - 1), centre, at(fine.sx, fine.sy + 1));
  return { sx: fine.sx + ox, sy: fine.sy + oy, change: fine.d };
}

export function frameStats(
  frame: Uint8Array,
  previous: Uint8Array | null,
  width = STATS_WIDTH,
  height = STATS_HEIGHT,
): FrameStats {
  let sum = 0;
  for (const value of frame) {
    sum += value;
  }
  let laplacian = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      laplacian += Math.abs(
        4 * (frame[i] ?? 0) -
          (frame[i - 1] ?? 0) -
          (frame[i + 1] ?? 0) -
          (frame[i - width] ?? 0) -
          (frame[i + width] ?? 0),
      );
      n++;
    }
  }
  const moved =
    previous === null ? { sx: 0, sy: 0, change: 0 } : movement(previous, frame, width, height);
  return {
    brightness: sum / frame.length,
    sharpness: n === 0 ? 0 : laplacian / n,
    dx: moved.sx / width,
    dy: moved.sy / height,
    change: moved.change,
  };
}
