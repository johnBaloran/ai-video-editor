/**
 * Branded types (docs/TYPESCRIPT.md §3).
 *
 * This is the ONLY module allowed to contain a type assertion. Every brand is created by a
 * constructor here that validates its input first, so a branded value is always valid.
 */

declare const brandTag: unique symbol;

export type Brand<T, B extends string> = T & { readonly [brandTag]: B };

function unsafeBrand<T, B extends string>(value: T): Brand<T, B> {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- branding needs one assertion; every caller in this file validates first (ADR-0007)
  return value as Brand<T, B>;
}

/** An integer number of frames (positions, durations or offsets) at some known frame rate. */
export type Frames = Brand<number, 'Frames'>;

export function isFrames(value: unknown): value is Frames {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/**
 * Converts a number to Frames. Throws on non-integers: passing a fractional frame count is a
 * programming error (use the time module's explicit rounding helpers instead).
 */
export function toFrames(value: number): Frames {
  if (!isFrames(value)) {
    throw new RangeError(`Frames must be a safe integer, got ${String(value)}`);
  }
  // Normalise -0 (e.g. from Math.ceil(-0.1)) so Object.is / Map keys treat it as 0.
  return unsafeBrand<number, 'Frames'>(value === 0 ? 0 : value);
}
