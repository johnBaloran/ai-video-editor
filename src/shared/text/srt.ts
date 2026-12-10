/** Reading .srt subtitle files into timed caption lines. */
import { appError } from '../errors';
import { err, ok } from '../result';
import type { Result } from '../result';

export interface Cue {
  /** Milliseconds. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;

function millis(value: string): number | null {
  const match = TIME.exec(value);
  if (match === null) {
    return null;
  }
  const [, h = '0', m = '0', s = '0', ms = '0'] = match;
  return ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms.padEnd(3, '0'));
}

/**
 * Parses SRT. Cues are sorted, and a cue that runs into the next is cut where the next begins
 * (captions never overlap). Formatting tags are removed.
 */
export function parseSrt(text: string): Result<Cue[]> {
  const blocks = text
    .replace(/^\u{FEFF}/u, '')
    .replace(/\r/g, '')
    .split(/\n\s*\n/);
  const cues: Cue[] = [];
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    const timing = lines.findIndex((line) => line.includes('-->'));
    if (timing === -1) {
      continue;
    }
    const [from = '', to = ''] = (lines[timing] ?? '').split('-->');
    const start = millis(from);
    const end = millis(to);
    const words = lines
      .slice(timing + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\{\\[^}]*\}/g, '')
      .trim();
    if (start === null || end === null || end <= start || words === '') {
      continue;
    }
    cues.push({ start, end, text: words.slice(0, 500) });
  }
  if (cues.length === 0) {
    return err(appError('VALIDATION', 'No captions found — is this an .srt file?'));
  }
  cues.sort((a, b) => a.start - b.start);
  return ok(
    cues
      .map((cue, index) => ({ ...cue, end: Math.min(cue.end, cues[index + 1]?.start ?? cue.end) }))
      .filter((cue) => cue.end > cue.start),
  );
}
