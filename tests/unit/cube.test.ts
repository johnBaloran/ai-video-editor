import { describe, expect, it } from 'vitest';

import { parseCube } from '../../src/shared/colour/cube';
import { gradePixel, NEUTRAL_COLOUR, withoutLut } from '../../src/shared/colour/grade';
import type { LutSource } from '../../src/shared/colour/grade';

/** A size-2 .cube that swaps red and blue. */
const SWAP = [
  '# swaps red and blue',
  'TITLE "Swap RB"',
  'LUT_3D_SIZE 2',
  'DOMAIN_MIN 0 0 0',
  'DOMAIN_MAX 1 1 1',
  // red fastest: (r,g,b) → (b,g,r)
  '0 0 0',
  '0 0 1',
  '0 1 0',
  '0 1 1',
  '1 0 0',
  '1 0 1',
  '1 1 0',
  '1 1 1',
].join('\n');

describe('.cube files', () => {
  it('reads a well-formed 3D LUT, with its title', () => {
    const parsed = parseCube(SWAP);
    expect(parsed.ok && parsed.value.title).toBe('Swap RB');
    expect(parsed.ok && parsed.value.size).toBe(2);
    expect(parsed.ok && Array.from(parsed.value.data.slice(3, 6))).toEqual([0, 0, 1]);
  });

  it('refuses anything that isn’t exactly a usable 3D LUT, saying why', () => {
    expect(parseCube('LUT_1D_SIZE 1024\n0 0 0')).toMatchObject({ ok: false });
    const short = parseCube('LUT_3D_SIZE 2\n0 0 0\n1 1 1');
    expect(!short.ok && short.error.message).toMatch(/2 entries where 8 are needed/);
    expect(parseCube('LUT_3D_SIZE 99')).toMatchObject({ ok: false });
    expect(parseCube(SWAP.replace('DOMAIN_MAX 1 1 1', 'DOMAIN_MAX 4 4 4'))).toMatchObject({
      ok: false,
    });
    expect(parseCube(SWAP.replace('0 0 1', 'oops'))).toMatchObject({ ok: false });
    expect(parseCube('0 0 0')).toMatchObject({ ok: false }); // no size
  });

  it('clamps slight overshoot to what can be shown', () => {
    const parsed = parseCube(SWAP.replace(/1 1 1$/, '1.02 1 1'));
    expect(parsed.ok && parsed.value.data[21]).toBe(1);
  });
});

describe('imported LUTs in a grade', () => {
  const parsed = parseCube(SWAP);
  const luts: LutSource = (id) =>
    id === '00000000-0000-4000-8000-000000000001' && parsed.ok ? parsed.value : undefined;
  const graded = {
    ...NEUTRAL_COLOUR,
    lut: { id: '00000000-0000-4000-8000-000000000001', strength: 1 },
  };

  it('applies first, blended by strength', () => {
    expect(gradePixel(graded, [0.8, 0.2, 0.1], luts)[2]).toBeCloseTo(0.8, 5);
    const half = gradePixel(
      { ...graded, lut: { ...graded.lut, strength: 0.5 } },
      [0.8, 0.2, 0.1],
      luts,
    );
    expect(half[0]).toBeCloseTo(0.45, 5);
  });

  it('is skipped while its data isn’t available, and can be removed', () => {
    expect(gradePixel(graded, [0.8, 0.2, 0.1])).toEqual([0.8, 0.2, 0.1]);
    expect('lut' in withoutLut(graded)).toBe(false);
  });
});
