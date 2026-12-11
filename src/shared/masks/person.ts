/**
 * What a clip does with its person mask, and the edge refinement both the preview and the
 * export apply to each mask (one function, so they match). Edge amounts are in mask pixels;
 * masks are always made with the long side at 512, so they mean the same on any footage.
 */
import { z } from 'zod';

export const PERSON_FILLS = ['none', 'white', 'grey'] as const;
export const PersonFillSchema = z.enum(PERSON_FILLS);
export type PersonFill = z.infer<typeof PersonFillSchema>;

/** Source frames (inclusive) where the mask is wrong: hide it, or hold the frame before. */
export const MaskFixSchema = z
  .object({
    from: z.number().int().min(0),
    to: z.number().int().min(0),
    action: z.enum(['hide', 'hold']),
  })
  .readonly()
  .refine((fix) => fix.to >= fix.from, 'A fix must end at or after its start');
export type MaskFix = z.infer<typeof MaskFixSchema>;

export const PersonParamsSchema = z
  .object({
    /** Draw the person again over text and pictures on the tracks above (text behind a person). */
    front: z.boolean(),
    /** Fill the person: solid white, or see-through grey (a silhouette). */
    fill: PersonFillSchema,
    /** Edge blur radius (mask pixels). */
    soften: z.number().int().min(0).max(12),
    /** Grow (+) or shrink (−) the person (mask pixels). */
    grow: z.number().int().min(-12).max(12),
    /** In source-frame order, not overlapping. */
    fixes: z.array(MaskFixSchema).max(64).readonly(),
  })
  .readonly()
  .refine(
    (person) =>
      person.fixes.every((fix, i) => i === 0 || fix.from > (person.fixes[i - 1]?.to ?? -1)),
    'Mask fixes must be in order and not overlap',
  );
export type PersonParams = z.infer<typeof PersonParamsSchema>;

export const DEFAULT_PERSON: PersonParams = {
  front: false,
  fill: 'none',
  soften: 2,
  grow: 0,
  fixes: [],
};

/** Opacity of the see-through grey fill. */
export const GREY_FILL = { level: 128, alpha: 0.6 } as const;

/** Does nothing (stored as no field). */
export function isNeutralPerson(person: PersonParams): boolean {
  return !person.front && person.fill === 'none';
}

/**
 * Which mask to use for a source frame, after fixes: the frame itself, the last frame before a
 * held range, or null (hidden, or outside the masks).
 */
export function maskFrameFor(
  person: PersonParams,
  sourceFrame: number,
  maskFrames: number,
): number | null {
  const fix = person.fixes.find(
    (candidate) => sourceFrame >= candidate.from && sourceFrame <= candidate.to,
  );
  const frame = fix === undefined ? sourceFrame : fix.action === 'hide' ? null : fix.from - 1;
  return frame === null || frame < 0 || frame >= maskFrames ? null : frame;
}

/** Adds a fix for one source frame, merging with a neighbouring fix of the same kind. */
export function addFix(
  fixes: readonly MaskFix[],
  frame: number,
  action: MaskFix['action'],
): MaskFix[] {
  const others = fixes.filter((fix) => frame < fix.from || frame > fix.to);
  const before = others.find((fix) => fix.to === frame - 1 && fix.action === action);
  const after = others.find((fix) => fix.from === frame + 1 && fix.action === action);
  const merged: MaskFix = {
    from: before?.from ?? frame,
    to: after?.to ?? frame,
    action,
  };
  return [...others.filter((fix) => fix !== before && fix !== after), merged].sort(
    (a, b) => a.from - b.from,
  );
}

/** Max (grow) or min (shrink) over a square of radius r, separably. */
function morph(
  mask: Uint8Array,
  width: number,
  height: number,
  r: number,
  grow: boolean,
): Uint8Array {
  const pick = grow ? Math.max : Math.min;
  const rows = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = mask[y * width + x] ?? 0;
      for (let d = -r; d <= r; d++) {
        const xx = Math.min(width - 1, Math.max(0, x + d));
        v = pick(v, mask[y * width + xx] ?? 0);
      }
      rows[y * width + x] = v;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = rows[y * width + x] ?? 0;
      for (let d = -r; d <= r; d++) {
        const yy = Math.min(height - 1, Math.max(0, y + d));
        v = pick(v, rows[yy * width + x] ?? 0);
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

/** Box blur of radius r along one axis (integer maths, edges clamped). */
function boxPass(
  input: Uint8Array,
  width: number,
  height: number,
  r: number,
  horizontal: boolean,
): Uint8Array {
  const out = new Uint8Array(input.length);
  const lines = horizontal ? height : width;
  const length = horizontal ? width : height;
  const at = (line: number, i: number): number => {
    const c = Math.min(length - 1, Math.max(0, i));
    return input[horizontal ? line * width + c : c * width + line] ?? 0;
  };
  const span = 2 * r + 1;
  for (let line = 0; line < lines; line++) {
    let sum = 0;
    for (let i = -r; i <= r; i++) {
      sum += at(line, i);
    }
    for (let i = 0; i < length; i++) {
      out[horizontal ? line * width + i : i * width + line] = Math.floor(
        (sum + (span >> 1)) / span,
      );
      sum += at(line, i + r + 1) - at(line, i - r);
    }
  }
  return out;
}

/** The mask with its edge grown/shrunk, then softened (three box passes ≈ a Gaussian). */
export function refineMask(
  mask: Uint8Array,
  width: number,
  height: number,
  person: Pick<PersonParams, 'soften' | 'grow'>,
): Uint8Array {
  let out =
    person.grow === 0 ? mask : morph(mask, width, height, Math.abs(person.grow), person.grow > 0);
  if (person.soften > 0) {
    const r = Math.max(1, Math.round(person.soften / 2));
    for (let pass = 0; pass < 3; pass++) {
      out = boxPass(boxPass(out, width, height, r, true), width, height, r, false);
    }
  }
  return out === mask ? new Uint8Array(mask) : out;
}
