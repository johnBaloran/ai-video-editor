/**
 * Reading .cube 3D LUT files (the common format from cameras and grading tools). Strict: a file
 * that isn't exactly a well-formed 3D LUT is refused with a reason, never half-applied.
 */
import { appError } from '../errors';
import { err, ok } from '../result';
import type { Result } from '../result';

export const MIN_CUBE_SIZE = 2;
export const MAX_CUBE_SIZE = 65;

export interface CubeLut {
  readonly title: string | null;
  readonly size: number;
  /** RGB triples, red changing fastest (the .cube order), output values 0–1. */
  readonly data: Float32Array;
}

export function parseCube(text: string): Result<CubeLut> {
  let size: number | null = null;
  let title: string | null = null;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];
  const fail = (message: string): Result<CubeLut> =>
    err(appError('VALIDATION', `This isn't a usable .cube LUT: ${message}.`));

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    const [keyword = '', ...rest] = line.split(/\s+/);
    switch (keyword) {
      case 'TITLE': {
        const named = line.slice('TITLE'.length).trim().replace(/^"|"$/g, '');
        title = named === '' ? null : named;
        continue;
      }
      case 'LUT_3D_SIZE': {
        const n = Number(rest[0]);
        if (!Number.isInteger(n) || n < MIN_CUBE_SIZE || n > MAX_CUBE_SIZE) {
          return fail(`its size must be ${String(MIN_CUBE_SIZE)}–${String(MAX_CUBE_SIZE)}`);
        }
        size = n;
        continue;
      }
      case 'LUT_1D_SIZE':
        return fail('it is a 1D LUT (only 3D LUTs are supported)');
      case 'DOMAIN_MIN':
      case 'DOMAIN_MAX':
      case 'LUT_3D_INPUT_RANGE': {
        const numbers = rest.map(Number);
        if (keyword === 'LUT_3D_INPUT_RANGE') {
          const [low = NaN, high = NaN] = numbers;
          domainMin = [low, low, low];
          domainMax = [high, high, high];
        } else if (numbers.length === 3 && numbers.every(Number.isFinite)) {
          const triple: [number, number, number] = [
            numbers[0] ?? 0,
            numbers[1] ?? 0,
            numbers[2] ?? 0,
          ];
          if (keyword === 'DOMAIN_MIN') {
            domainMin = triple;
          } else {
            domainMax = triple;
          }
        } else {
          return fail(`${keyword} needs three numbers`);
        }
        continue;
      }
      default: {
        const numbers = line.split(/\s+/).map(Number);
        if (numbers.length !== 3 || !numbers.every(Number.isFinite)) {
          return fail(`unexpected line “${line.slice(0, 40)}”`);
        }
        values.push(...numbers);
      }
    }
  }
  if (size === null) {
    return fail('it has no LUT_3D_SIZE');
  }
  if (domainMin.some((v) => v !== 0) || domainMax.some((v) => v !== 1)) {
    return fail('only the 0–1 input range is supported');
  }
  const expected = size * size * size * 3;
  if (values.length !== expected) {
    return fail(
      `it has ${String(values.length / 3)} entries where ${String(expected / 3)} are needed`,
    );
  }
  if (values.some((v) => v < -0.5 || v > 1.5)) {
    return fail('its values are outside the expected range');
  }
  // Out-of-range outputs (some LUTs overshoot slightly) are clamped to what can be shown.
  return ok({ title, size, data: Float32Array.from(values, (v) => Math.min(1, Math.max(0, v))) });
}
