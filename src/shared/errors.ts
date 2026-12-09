/** Serialisable error shape used across IPC and in Result values. No stack traces leave main. */

export const ERROR_CODES = [
  'VALIDATION',
  'NOT_FOUND',
  'IO',
  'UNSUPPORTED',
  'CANCELLED',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface AppError {
  readonly code: ErrorCode;
  readonly message: string;
}

export function appError(code: ErrorCode, message: string): AppError {
  return { code, message };
}

/** Normalises anything caught in a `catch (e)` block (which is `unknown`) into an AppError. */
export function toAppError(caught: unknown): AppError {
  if (isAppError(caught)) {
    return caught;
  }
  if (caught instanceof Error) {
    return appError('INTERNAL', caught.message);
  }
  if (typeof caught === 'string') {
    return appError('INTERNAL', caught);
  }
  return appError('INTERNAL', 'Unknown error');
}

export function isAppError(value: unknown): value is AppError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const code: unknown = Reflect.get(value, 'code');
  const message: unknown = Reflect.get(value, 'message');
  return (
    typeof message === 'string' &&
    typeof code === 'string' &&
    ERROR_CODES.some((known) => known === code)
  );
}
