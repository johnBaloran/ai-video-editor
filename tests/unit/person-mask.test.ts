import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PERSON,
  PersonParamsSchema,
  addFix,
  isNeutralPerson,
  maskFrameFor,
  refineMask,
} from '../../src/shared/masks/person';

/** A 40×20 mask with a filled 10×10 square at (15, 5). */
function square(): Uint8Array {
  const mask = new Uint8Array(40 * 20);
  for (let y = 5; y < 15; y++) {
    for (let x = 15; x < 25; x++) {
      mask[y * 40 + x] = 255;
    }
  }
  return mask;
}
const filled = (mask: Uint8Array): number => mask.filter((v) => v === 255).length;

describe('person mask edges', () => {
  it('grows and shrinks by whole mask pixels', () => {
    expect(filled(refineMask(square(), 40, 20, { soften: 0, grow: 0 }))).toBe(100);
    expect(filled(refineMask(square(), 40, 20, { soften: 0, grow: 2 }))).toBe(14 * 14);
    expect(filled(refineMask(square(), 40, 20, { soften: 0, grow: -2 }))).toBe(6 * 6);
  });

  it('softens the edge without moving it, and never changes the input', () => {
    const input = square();
    const soft = refineMask(input, 40, 20, { soften: 2, grow: 0 });
    expect(filled(input)).toBe(100);
    // Deep inside stays solid, far outside stays empty, the edge is in between.
    expect(soft[10 * 40 + 20]).toBe(255);
    expect(soft[10 * 40 + 2]).toBe(0);
    const edge = soft[10 * 40 + 15] ?? 0;
    expect(edge).toBeGreaterThan(80);
    expect(edge).toBeLessThan(200);
    // Symmetric: the left and right edges match.
    expect(soft[10 * 40 + 14]).toBe(soft[10 * 40 + 25]);
  });

  it('is the same every time (preview and export run the same maths)', () => {
    const a = refineMask(square(), 40, 20, { soften: 5, grow: 1 });
    const b = refineMask(square(), 40, 20, { soften: 5, grow: 1 });
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});

describe('mask fixes', () => {
  const person = {
    ...DEFAULT_PERSON,
    front: true,
    fixes: [
      { from: 10, to: 12, action: 'hide' as const },
      { from: 20, to: 25, action: 'hold' as const },
    ],
  };
  it('hides, holds the frame before, and stays inside the masks', () => {
    expect(maskFrameFor(person, 5, 100)).toBe(5);
    expect(maskFrameFor(person, 11, 100)).toBeNull();
    expect(maskFrameFor(person, 22, 100)).toBe(19);
    expect(maskFrameFor(person, 26, 100)).toBe(26);
    expect(maskFrameFor(person, 100, 100)).toBeNull();
    expect(
      maskFrameFor({ ...person, fixes: [{ from: 0, to: 3, action: 'hold' }] }, 1, 100),
    ).toBeNull();
  });

  it('rejects overlapping or reversed fixes, and treats "nothing" as neutral', () => {
    expect(
      PersonParamsSchema.safeParse({
        ...person,
        fixes: [
          { from: 10, to: 20, action: 'hide' },
          { from: 15, to: 30, action: 'hide' },
        ],
      }).success,
    ).toBe(false);
    expect(
      PersonParamsSchema.safeParse({ ...person, fixes: [{ from: 9, to: 3, action: 'hide' }] })
        .success,
    ).toBe(false);
    expect(isNeutralPerson(DEFAULT_PERSON)).toBe(true);
    expect(isNeutralPerson({ ...DEFAULT_PERSON, fill: 'grey' })).toBe(false);
  });

  it('adds fixes a frame at a time, joining neighbours of the same kind', () => {
    let fixes = addFix([], 10, 'hide');
    fixes = addFix(fixes, 11, 'hide');
    fixes = addFix(fixes, 13, 'hide');
    expect(fixes).toEqual([
      { from: 10, to: 11, action: 'hide' },
      { from: 13, to: 13, action: 'hide' },
    ]);
    fixes = addFix(fixes, 12, 'hide');
    expect(fixes).toEqual([{ from: 10, to: 13, action: 'hide' }]);
    // A different fix on a covered frame replaces the whole range it was in.
    fixes = addFix(fixes, 5, 'hold');
    expect(fixes.map((fix) => fix.action)).toEqual(['hold', 'hide']);
    expect(PersonParamsSchema.safeParse({ ...DEFAULT_PERSON, fixes }).success).toBe(true);
  });
});
