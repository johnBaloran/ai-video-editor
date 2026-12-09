import { describe, expect, it } from 'vitest';

import { appError, isAppError, toAppError } from '../../src/shared/errors';
import { err, ok } from '../../src/shared/result';

describe('toAppError', () => {
  it('passes AppErrors through unchanged', () => {
    const original = appError('NOT_FOUND', 'missing');
    expect(toAppError(original)).toBe(original);
  });

  it('converts Error instances without leaking stacks', () => {
    const converted = toAppError(new Error('boom'));
    expect(converted).toEqual({ code: 'INTERNAL', message: 'boom' });
    expect(Object.keys(converted)).toEqual(['code', 'message']);
  });

  it('converts strings and unknown values', () => {
    expect(toAppError('bad')).toEqual({ code: 'INTERNAL', message: 'bad' });
    expect(toAppError(42)).toEqual({ code: 'INTERNAL', message: 'Unknown error' });
    expect(toAppError(null)).toEqual({ code: 'INTERNAL', message: 'Unknown error' });
  });
});

describe('isAppError', () => {
  it('rejects objects with unknown codes', () => {
    expect(isAppError({ code: 'NOPE', message: 'x' })).toBe(false);
    expect(isAppError({ code: 'IO' })).toBe(false);
  });
});

describe('Result', () => {
  it('narrows on ok', () => {
    const results = [ok(1), err(appError('IO', 'disk'))];
    const values = results.map((r) => (r.ok ? r.value : r.error.code));
    expect(values).toEqual([1, 'IO']);
  });
});
