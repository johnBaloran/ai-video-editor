/** HTTP Range header parsing for the media protocol (kept Electron-free for tests). */

export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Parses a single-range header ("bytes=0-", "bytes=100-199", "bytes=-500").
 * Returns null for absent/unsupported headers (serve the whole file) and 'invalid' when the
 * range can't be satisfied.
 */
export function parseRange(header: string | null, size: number): ByteRange | null | 'invalid' {
  if (header === null) {
    return null;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) {
    return null;
  }
  const [, rawStart = '', rawEnd = ''] = match;
  if (rawStart === '' && rawEnd === '') {
    return 'invalid';
  }
  let start: number;
  let end: number;
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  }
  return start > end || start >= size ? 'invalid' : { start, end };
}
