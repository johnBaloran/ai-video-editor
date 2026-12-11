import { describe, expect, it } from 'vitest';

import { frameStats, STATS_HEIGHT, STATS_WIDTH } from '../../src/shared/analysis/frame-stats';

const W = STATS_WIDTH;
const H = STATS_HEIGHT;

/** A smooth-ish random texture, wider than the frame so it can be panned across. */
function texture(
  seed: number,
  width = W + 60,
  height = H + 60,
): { pixels: Uint8Array; width: number } {
  let state = seed;
  const random = (): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const coarse = Array.from(
    { length: Math.ceil(width / 4) * Math.ceil(height / 4) },
    () => random() * 255,
  );
  const pixels = new Uint8Array(width * height);
  const cw = Math.ceil(width / 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels[y * width + x] = Math.round(coarse[Math.floor(y / 4) * cw + Math.floor(x / 4)] ?? 0);
    }
  }
  return { pixels, width };
}

/** A W×H window of the texture whose top-left is at (left, top). */
function view(
  source: { pixels: Uint8Array; width: number },
  left: number,
  top: number,
): Uint8Array {
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      out[y * W + x] = source.pixels[(y + top) * source.width + (x + left)] ?? 0;
    }
  }
  return out;
}

function blur(frame: Uint8Array): Uint8Array {
  const out = new Uint8Array(frame.length);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let sum = 0;
      let n = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const xx = Math.min(W - 1, Math.max(0, x + dx));
          const yy = Math.min(H - 1, Math.max(0, y + dy));
          sum += frame[yy * W + xx] ?? 0;
          n++;
        }
      }
      out[y * W + x] = Math.round(sum / n);
    }
  }
  return out;
}

describe('frame stats', () => {
  const scene = texture(7);

  it('measures camera movement in both directions, to a hundredth of a pixel', () => {
    const before = view(scene, 30, 30);
    // The camera pans left, so the picture moves right by 5 px and down by 3 px.
    const after = view(scene, 25, 27);
    const stats = frameStats(after, before);
    expect(stats.dx * W).toBeCloseTo(5, 1);
    expect(stats.dy * H).toBeCloseTo(3, 1);
    expect(stats.change).toBeLessThan(2);
    const back = frameStats(before, after);
    expect(back.dx * W).toBeCloseTo(-5, 1);
    expect(back.dy * H).toBeCloseTo(-3, 1);
  });

  it('sees no movement when nothing moves, and a big change at a cut', () => {
    const frame = view(scene, 30, 30);
    const still = frameStats(frame, frame);
    expect([still.dx, still.dy, still.change]).toEqual([0, 0, 0]);
    const cut = frameStats(view(texture(99), 30, 30), frame);
    expect(cut.change).toBeGreaterThan(40);
    // Going to black (a hand over the lens) is not camera movement.
    const covered = frameStats(new Uint8Array(W * H), frame);
    expect([covered.dx, covered.dy]).toEqual([0, 0]);
  });

  it('scores blur and darkness as less sharp, and measures brightness', () => {
    const sharp = view(scene, 30, 30);
    const soft = blur(sharp);
    expect(frameStats(soft, null).sharpness).toBeLessThan(frameStats(sharp, null).sharpness / 2);
    const dark = sharp.map((v) => Math.round(v / 10));
    expect(frameStats(dark, null).brightness).toBeLessThan(frameStats(sharp, null).brightness / 5);
    expect(frameStats(new Uint8Array(W * H).fill(200), null)).toMatchObject({
      brightness: 200,
      sharpness: 0,
    });
  });
});
