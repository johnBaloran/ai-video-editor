/**
 * Advanced grading, applied after the basic adjustments and compiled into the same LUT: tone
 * curves (master and per channel), eight-band HSL (hue, saturation and lightness per colour
 * range) and lift / gamma / gain colour wheels. All optional, so older grades still parse.
 */
import { z } from 'zod';

const Unit = z.number().min(0).max(1);

export const CurvePointSchema = z.object({ x: Unit, y: Unit }).readonly();
export type CurvePoint = z.infer<typeof CurvePointSchema>;
const CurveSchema = z
  .array(CurvePointSchema)
  .min(2)
  .max(16)
  .readonly()
  .refine(
    (points) =>
      points.every((point, index) => index === 0 || point.x > (points[index - 1]?.x ?? 0)),
    'Curve points must be in order',
  );

export const CurvesSchema = z
  .object({ master: CurveSchema, red: CurveSchema, green: CurveSchema, blue: CurveSchema })
  .readonly();
export type Curves = z.infer<typeof CurvesSchema>;

export const STRAIGHT: readonly CurvePoint[] = [
  { x: 0, y: 0 },
  { x: 1, y: 1 },
];

/** Colour ranges for HSL, by hue in degrees. */
export const HSL_BANDS = [
  ['red', 0],
  ['orange', 30],
  ['yellow', 60],
  ['green', 120],
  ['aqua', 180],
  ['blue', 240],
  ['purple', 280],
  ['magenta', 320],
] as const;
export type HslBand = (typeof HSL_BANDS)[number][0];

const BandSchema = z
  .object({
    /** Hue shift in degrees. */
    hue: z.number().min(-30).max(30),
    saturation: z.number().min(-100).max(100),
    lightness: z.number().min(-100).max(100),
  })
  .readonly();
export type BandAdjustment = z.infer<typeof BandSchema>;
/** Every band is present (neutral bands are all zero). */
export const HslSchema = z.record(z.enum(HSL_BANDS.map(([name]) => name)), BandSchema).readonly();
export type Hsl = z.infer<typeof HslSchema>;

const WheelSchema = z
  .object({
    /** Direction of the tint, in degrees (0 = red, 120 = green, 240 = blue). */
    hue: z.number().min(0).max(360),
    /** How strong the tint is, 0–1. */
    amount: Unit,
    /** Brightness of the range, −1 to 1. */
    luma: z.number().min(-1).max(1),
  })
  .readonly();
export type Wheel = z.infer<typeof WheelSchema>;
export const WheelsSchema = z
  .object({ lift: WheelSchema, gamma: WheelSchema, gain: WheelSchema })
  .readonly();
export type Wheels = z.infer<typeof WheelsSchema>;
export const NEUTRAL_WHEEL: Wheel = { hue: 0, amount: 0, luma: 0 };

type Rgb = readonly [number, number, number];

// --- curves -----------------------------------------------------------------------------------

/** Monotone cubic interpolation (Fritsch–Carlson): smooth, and never overshoots its points. */
export function evalCurve(points: readonly CurvePoint[], x: number): number {
  const n = points.length;
  const first = points[0];
  const last = points[n - 1];
  if (first === undefined || last === undefined) {
    return x;
  }
  if (x <= first.x) {
    return first.y;
  }
  if (x >= last.x) {
    return last.y;
  }
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    slopes.push(a === undefined || b === undefined ? 0 : (b.y - a.y) / (b.x - a.x));
  }
  const tangents = points.map((_, i) => {
    const before = slopes[i - 1];
    const after = slopes[i];
    if (before === undefined) {
      return after ?? 0;
    }
    if (after === undefined) {
      return before;
    }
    return before * after <= 0 ? 0 : (before + after) / 2;
  });
  for (let i = 0; i < n - 1; i++) {
    const slope = slopes[i] ?? 0;
    if (slope === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const a = (tangents[i] ?? 0) / slope;
    const b = (tangents[i + 1] ?? 0) / slope;
    const length = a * a + b * b;
    if (length > 9) {
      const scale = 3 / Math.sqrt(length);
      tangents[i] = scale * a * slope;
      tangents[i + 1] = scale * b * slope;
    }
  }
  let i = 0;
  while ((points[i + 1]?.x ?? 1) < x) {
    i++;
  }
  const a = points[i] ?? first;
  const b = points[i + 1] ?? last;
  const h = b.x - a.x;
  const t = (x - a.x) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * a.y +
    (t3 - 2 * t2 + t) * h * (tangents[i] ?? 0) +
    (-2 * t3 + 3 * t2) * b.y +
    (t3 - t2) * h * (tangents[i + 1] ?? 0)
  );
}

const isStraight = (points: readonly CurvePoint[]): boolean =>
  points.every((point) => point.x === point.y);

export function curvesNeutral(curves: Curves | undefined): boolean {
  return (
    curves === undefined || [curves.master, curves.red, curves.green, curves.blue].every(isStraight)
  );
}

export function applyCurves(curves: Curves, [r, g, b]: Rgb): Rgb {
  const m = (v: number): number => evalCurve(curves.master, v);
  return [evalCurve(curves.red, m(r)), evalCurve(curves.green, m(g)), evalCurve(curves.blue, m(b))];
}

// --- HSL --------------------------------------------------------------------------------------

function toHsl([r, g, b]: Rgb): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-9) {
    return [0, 0, l];
  }
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) * 60
      : max === g
        ? ((b - r) / d + 2) * 60
        : ((r - g) / d + 4) * 60;
  return [h, s, l];
}

function fromHsl(h: number, s: number, l: number): Rgb {
  if (s <= 0) {
    return [l, l, l];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t0: number): number => {
    const t = ((t0 % 1) + 1) % 1;
    if (t < 1 / 6) {
      return p + (q - p) * 6 * t;
    }
    if (t < 1 / 2) {
      return q;
    }
    if (t < 2 / 3) {
      return p + (q - p) * (2 / 3 - t) * 6;
    }
    return p;
  };
  const hue = h / 360;
  return [channel(hue + 1 / 3), channel(hue), channel(hue - 1 / 3)];
}

const ZERO_BAND: BandAdjustment = { hue: 0, saturation: 0, lightness: 0 };

/** The band adjustments at hue `h`, blended between the two nearest band centres. */
export function bandAt(hsl: Hsl, h: number): BandAdjustment {
  const hue = ((h % 360) + 360) % 360;
  for (let i = 0; i < HSL_BANDS.length; i++) {
    const [name, from] = HSL_BANDS[i] ?? HSL_BANDS[0];
    const [nextName, nextAt] = HSL_BANDS[(i + 1) % HSL_BANDS.length] ?? HSL_BANDS[0];
    const to = nextAt <= from ? nextAt + 360 : nextAt;
    const at = hue < from ? hue + 360 : hue;
    if (at >= from && at < to) {
      const t = (at - from) / (to - from);
      const a = hsl[name];
      const b = hsl[nextName];
      return {
        hue: a.hue + (b.hue - a.hue) * t,
        saturation: a.saturation + (b.saturation - a.saturation) * t,
        lightness: a.lightness + (b.lightness - a.lightness) * t,
      };
    }
  }
  return ZERO_BAND;
}

export function hslNeutral(hsl: Hsl | undefined): boolean {
  return (
    hsl === undefined ||
    Object.values(hsl).every(
      (band) => band.hue === 0 && band.saturation === 0 && band.lightness === 0,
    )
  );
}

/** Greys are left alone; the more colourful a pixel, the more its band's adjustment applies. */
export function applyHsl(hsl: Hsl, rgb: Rgb): Rgb {
  const [h, s, l] = toHsl(rgb);
  const weight = Math.min(1, s / 0.15);
  if (weight <= 0) {
    return rgb;
  }
  const band = bandAt(hsl, h);
  const saturation = Math.min(1, Math.max(0, s * (1 + (band.saturation / 100) * weight)));
  const lightness = Math.min(1, Math.max(0, l + (band.lightness / 100) * 0.25 * weight * s));
  return fromHsl(h + band.hue * weight, saturation, lightness);
}

// --- wheels -----------------------------------------------------------------------------------

/** A wheel's tint as a zero-average RGB offset (a pure colour shift, no brightness change). */
function tint(wheel: Wheel): Rgb {
  const radians = (wheel.hue * Math.PI) / 180;
  const r = Math.cos(radians);
  const g = Math.cos(radians - (2 * Math.PI) / 3);
  const b = Math.cos(radians + (2 * Math.PI) / 3);
  return [r * wheel.amount, g * wheel.amount, b * wheel.amount];
}

export function wheelsNeutral(wheels: Wheels | undefined): boolean {
  return (
    wheels === undefined ||
    [wheels.lift, wheels.gamma, wheels.gain].every((w) => w.amount === 0 && w.luma === 0)
  );
}

/** Lift moves shadows, gamma the midtones, gain the highlights — each a tint plus brightness. */
export function applyWheels(wheels: Wheels, [r, g, b]: Rgb): Rgb {
  const lift = tint(wheels.lift);
  const gamma = tint(wheels.gamma);
  const gain = tint(wheels.gain);
  const channel = (v: number, i: 0 | 1 | 2): number => {
    const lifted = v + (lift[i] * 0.1 + wheels.lift.luma * 0.1) * (1 - v);
    const gained = lifted * (1 + gain[i] * 0.2 + wheels.gain.luma * 0.25);
    const exponent = 1 / Math.max(0.2, 1 + gamma[i] * 0.25 + wheels.gamma.luma * 0.4);
    return gained <= 0 ? gained : Math.pow(gained, exponent);
  };
  return [channel(r, 0), channel(g, 1), channel(b, 2)];
}
