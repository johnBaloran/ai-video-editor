/**
 * Colour grading: a clip's basic adjustments, compiled to a 3D LUT. The same LUT data drives the
 * WebGL preview (a 3D texture) and export (FFmpeg `lut3d` reading a .cube file), so what you
 * see while grading is what you get. Everything here is pure, display-referred maths on
 * Rec.709-encoded RGB in 0–1: the LUT's input is the decoded video's RGB.
 */
import { z } from 'zod';

import {
  applyCurves,
  applyHsl,
  applyWheels,
  curvesNeutral,
  CurvesSchema,
  hslNeutral,
  HslSchema,
  wheelsNeutral,
  WheelsSchema,
} from './advanced';
import type { CubeLut } from './cube';

const Amount = z.number().min(-100).max(100);

export const ColourParamsSchema = z
  .object({
    /** Stops of light, applied in linear light: +1 doubles it. */
    exposure: z.number().min(-4).max(4),
    /** Midtones up or down, keeping black and white where they are. */
    brightness: Amount,
    contrast: Amount,
    highlights: Amount,
    shadows: Amount,
    /** Moves the white point: + brighter whites, − pulls clipped whites back. */
    whites: Amount,
    /** Moves the black point: + lifts blacks (faded), − deepens them. */
    blacks: Amount,
    /** + warmer (amber), − cooler (blue). */
    temperature: Amount,
    /** + magenta, − green. */
    tint: Amount,
    saturation: Amount,
    /** Saturation that boosts muted colours more than already-strong ones (kinder to skin). */
    vibrance: Amount,
    /** Tone curves, master and per channel. */
    curves: CurvesSchema.optional(),
    /** Hue, saturation and lightness per colour range. */
    hsl: HslSchema.optional(),
    /** Lift / gamma / gain colour wheels. */
    wheels: WheelsSchema.optional(),
    /** An imported LUT (by id, stored in the project), blended in first at `strength`. */
    lut: z
      .object({ id: z.uuid(), strength: z.number().min(0).max(1) })
      .readonly()
      .optional(),
  })
  .readonly();
export type ColourParams = z.infer<typeof ColourParamsSchema>;

export const NEUTRAL_COLOUR: ColourParams = {
  exposure: 0,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  saturation: 0,
  vibrance: 0,
};

/** The grade with no imported LUT (re-validated, so the result is a well-formed grade). */
export function withoutLut(params: ColourParams): ColourParams {
  return ColourParamsSchema.parse(
    Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'lut')),
  );
}

/** True when the basic sliders are all at zero. */
function basicNeutral(params: ColourParams): boolean {
  return (
    params.exposure === 0 &&
    params.brightness === 0 &&
    params.contrast === 0 &&
    params.highlights === 0 &&
    params.shadows === 0 &&
    params.whites === 0 &&
    params.blacks === 0 &&
    params.temperature === 0 &&
    params.tint === 0 &&
    params.saturation === 0 &&
    params.vibrance === 0
  );
}

export function isNeutral(params: ColourParams): boolean {
  return (
    (params.lut === undefined || params.lut.strength === 0) &&
    basicNeutral(params) &&
    curvesNeutral(params.curves) &&
    hslNeutral(params.hsl) &&
    wheelsNeutral(params.wheels)
  );
}

export type Rgb = readonly [number, number, number];

const GAMMA = 2.4; // Rec.709 / BT.1886 display
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const toLinear = (v: number): number => Math.pow(Math.max(0, v), GAMMA);
const toDisplay = (v: number): number => Math.pow(Math.max(0, v), 1 / GAMMA);
const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const each = (f: (v: number) => number, [r, g, b]: Rgb): Rgb => [f(r), f(g), f(b)];
const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};
/** Rolls values above 0.9 off smoothly towards 1 instead of clipping them hard. */
const softClip = (v: number): number => (v <= 0.9 ? v : 0.9 + 0.1 * Math.tanh((v - 0.9) / 0.1));

/** One colour through the grade. Neutral params return the input unchanged. */
/** Imported LUTs by id (undefined while one isn't loaded: it's then skipped). */
export type LutSource = (id: string) => CubeLut | undefined;

export function gradePixel(params: ColourParams, input: Rgb, luts?: LutSource): Rgb {
  if (isNeutral(params)) {
    return input;
  }
  let rgb = input;
  // An imported LUT goes first (camera and creative LUTs expect the untouched picture).
  const cube = params.lut === undefined ? undefined : luts?.(params.lut.id);
  if (params.lut !== undefined && cube !== undefined) {
    const looked = applyLut(cube.data, rgb, cube.size);
    const t = params.lut.strength;
    rgb = [
      rgb[0] + (looked[0] - rgb[0]) * t,
      rgb[1] + (looked[1] - rgb[1]) * t,
      rgb[2] + (looked[2] - rgb[2]) * t,
    ];
  }
  let out = basicNeutral(params) ? rgb : basicGrade(params, rgb);
  // Then the colour wheels, curves and HSL, in that order (as most grading tools apply them).
  if (params.wheels !== undefined && !wheelsNeutral(params.wheels)) {
    out = applyWheels(params.wheels, out);
  }
  if (params.curves !== undefined && !curvesNeutral(params.curves)) {
    out = applyCurves(params.curves, each(clamp01, out));
  }
  if (params.hsl !== undefined && !hslNeutral(params.hsl)) {
    out = applyHsl(params.hsl, each(clamp01, out));
  }
  return each(clamp01, out);
}

/** The basic adjustments (exposure → vibrance), ending in a soft roll-off below white. */
function basicGrade(params: ColourParams, [r0, g0, b0]: Rgb): Rgb {
  let [r, g, b] = [r0, g0, b0];

  // Black and white points (display values).
  const black = -params.blacks / 1000; // ±0.1
  const white = 1 - params.whites / 1000;
  [r, g, b] = each((v) => (v - black) / (white - black), [r, g, b]);

  // Exposure and white balance, in linear light. The balance gains are normalised so a grey
  // keeps its brightness while its colour shifts.
  const gain = Math.pow(2, params.exposure);
  const warm = (params.temperature / 100) * 0.45;
  const magenta = (params.tint / 100) * 0.2;
  const balance: Rgb = [1 + warm, 1 - magenta, 1 - warm];
  const norm = luma(...balance);
  r = toLinear(r) * gain * (balance[0] / norm);
  g = toLinear(g) * gain * (balance[1] / norm);
  b = toLinear(b) * gain * (balance[2] / norm);
  [r, g, b] = each(toDisplay, [r, g, b]);

  // Contrast. More = blend towards an S-curve that keeps black and white where they are, so
  // shadows get deeper without crushing to black; less = flatten towards middle grey.
  if (params.contrast > 0) {
    const k = params.contrast / 100;
    [r, g, b] = each(
      (v) => {
        const t = clamp01(v);
        return v + k * (t * t * (3 - 2 * t) - t);
      },
      [r, g, b],
    );
  } else if (params.contrast < 0) {
    const pivot = 0.46; // display middle grey (≈ 18% linear)
    const slope = 1 + params.contrast / 200;
    [r, g, b] = each((v) => pivot + (v - pivot) * slope, [r, g, b]);
  }

  // Highlights and shadows: lift or lower the brightest / darkest tones, keeping their colour.
  const y = luma(r, g, b);
  const highlightWeight = smoothstep(0.45, 1, y);
  const shadowWeight = 1 - smoothstep(0, 0.55, y);
  const toned =
    y +
    (params.highlights / 100) * 0.25 * highlightWeight +
    (params.shadows / 100) * 0.25 * shadowWeight;
  if (y > 1e-5) {
    const ratio = Math.max(0, toned) / y;
    [r, g, b] = [r * ratio, g * ratio, b * ratio];
  } else {
    [r, g, b] = [r + toned - y, g + toned - y, b + toned - y];
  }

  // Brightness: a midtone curve that leaves 0 and 1 in place.
  if (params.brightness !== 0) {
    const power = Math.pow(2, -params.brightness / 100);
    [r, g, b] = each((v) => (v <= 0 || v >= 1 ? v : Math.pow(v, power)), [r, g, b]);
  }

  // Saturation, then vibrance (weighted towards muted colours).
  const grey = luma(r, g, b);
  const current = Math.max(r, g, b) - Math.min(r, g, b);
  const amount =
    (1 + params.saturation / 100) * (1 + (params.vibrance / 100) * (1 - clamp01(current)));
  [r, g, b] = each((v) => grey + (v - grey) * amount, [r, g, b]);

  return each((v) => clamp01(softClip(v)), [r, g, b]);
}

export const LUT_SIZE = 33;

/**
 * The grade sampled on an N×N×N grid: RGB triples with red changing fastest, then green, then
 * blue — the order of a .cube file and of a WebGL 3D texture (x = red, y = green, z = blue).
 */
export function compileLut(params: ColourParams, size = LUT_SIZE, luts?: LutSource): Float32Array {
  return sampleLut((rgb) => gradePixel(params, rgb, luts), size);
}

/** Any per-pixel colour function sampled on an N×N×N grid (the same order as compileLut). */
export function sampleLut(transform: (rgb: Rgb) => Rgb, size = LUT_SIZE): Float32Array {
  const data = new Float32Array(size * size * size * 3);
  let offset = 0;
  for (let bi = 0; bi < size; bi++) {
    for (let gi = 0; gi < size; gi++) {
      for (let ri = 0; ri < size; ri++) {
        const out = transform([ri / (size - 1), gi / (size - 1), bi / (size - 1)]);
        data[offset] = out[0];
        data[offset + 1] = out[1];
        data[offset + 2] = out[2];
        offset += 3;
      }
    }
  }
  return data;
}

/** The LUT as a .cube file, for FFmpeg's `lut3d` filter. */
export function cubeFile(lut: Float32Array, size = LUT_SIZE): string {
  const lines = [`LUT_3D_SIZE ${String(size)}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let i = 0; i < lut.length; i += 3) {
    lines.push(
      `${(lut[i] ?? 0).toFixed(6)} ${(lut[i + 1] ?? 0).toFixed(6)} ${(lut[i + 2] ?? 0).toFixed(6)}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/** Looks a colour up in a LUT with trilinear interpolation (what the shader and `lut3d` do). */
export function applyLut(lut: Float32Array, rgb: Rgb, size = LUT_SIZE): Rgb {
  const cell = (v: number): { i: number; t: number } => {
    const scaled = clamp01(v) * (size - 1);
    const i = Math.min(size - 2, Math.floor(scaled));
    return { i, t: scaled - i };
  };
  const x = cell(rgb[0]);
  const y = cell(rgb[1]);
  const z = cell(rgb[2]);
  const at = (xi: number, yi: number, zi: number, c: number): number =>
    lut[((zi * size + yi) * size + xi) * 3 + c] ?? 0;
  const lerp = (a: number, b: number, t: number): number => a * (1 - t) + b * t;
  const channel = (c: number): number => {
    const row = (yi: number, zi: number): number =>
      lerp(at(x.i, yi, zi, c), at(x.i + 1, yi, zi, c), x.t);
    const plane = (zi: number): number => lerp(row(y.i, zi), row(y.i + 1, zi), y.t);
    return lerp(plane(z.i), plane(z.i + 1), z.t);
  };
  return [channel(0), channel(1), channel(2)];
}
