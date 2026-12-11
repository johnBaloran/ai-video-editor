/**
 * A clip's transcript: every word with its time (milliseconds of source time), grouped into
 * sentences for reading and searching. Filler words are recognised for rough cuts.
 */
import { z } from 'zod';

import type { FootageNote } from './analysis/search';
import type { Rational } from './time';

export const TranscriptWordSchema = z
  .object({
    text: z.string().min(1).max(80),
    /** Milliseconds from the start of the source. */
    from: z.number().int().min(0),
    to: z.number().int().min(0),
  })
  .readonly();
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

export const TranscriptSchema = z
  .object({
    version: z.literal(1),
    /** Detected language code (e.g. "en"), when known. */
    language: z.string().max(10).nullable(),
    model: z.string().max(40),
    words: z.array(TranscriptWordSchema).max(200_000).readonly(),
  })
  .readonly();
export type Transcript = z.infer<typeof TranscriptSchema>;

export interface TranscriptSentence {
  readonly from: number;
  readonly to: number;
  /** Index of its first word, and how many words. */
  readonly start: number;
  readonly count: number;
  readonly text: string;
}

/** A pause this long (ms) starts a new sentence even without punctuation. */
const SENTENCE_PAUSE = 800;
const SENTENCE_MAX = 12_000;

/** Words grouped into sentences: at end punctuation, a long pause, or ~12 s. */
export function sentences(words: readonly TranscriptWord[]): TranscriptSentence[] {
  const out: TranscriptSentence[] = [];
  let start = 0;
  words.forEach((word, i) => {
    const next = words[i + 1];
    const first = words[start];
    const ends =
      next === undefined ||
      /[.!?…]["”’)]*$/.test(word.text) ||
      next.from - word.to >= SENTENCE_PAUSE ||
      (first !== undefined && next.to - first.from > SENTENCE_MAX);
    if (ends && first !== undefined) {
      const group = words.slice(start, i + 1);
      out.push({
        from: first.from,
        to: word.to,
        start,
        count: group.length,
        text: group.map((w) => w.text).join(' '),
      });
      start = i + 1;
    }
  });
  return out;
}

const FILLERS = new Set(['um', 'umm', 'uh', 'uhm', 'uhh', 'er', 'erm', 'ah', 'hmm', 'mm', 'mhm']);

/** "Um," "uh…" and the like (not words like "like" or "so", which often carry meaning). */
export function isFiller(word: string): boolean {
  return FILLERS.has(word.toLowerCase().replace(/[^\p{L}]/gu, ''));
}

export function msToFrame(ms: number, rate: Rational, rounding: 'floor' | 'ceil'): number {
  const exact = (ms * rate.num) / (rate.den * 1000);
  return rounding === 'floor' ? Math.floor(exact + 1e-9) : Math.ceil(exact - 1e-9);
}

/** Search notes: one per sentence, in source frames at `rate`. */
export function transcriptNotes(transcript: Transcript, rate: Rational): FootageNote[] {
  return sentences(transcript.words).map((sentence) => ({
    from: msToFrame(sentence.from, rate, 'floor'),
    to: Math.max(msToFrame(sentence.from, rate, 'floor') + 1, msToFrame(sentence.to, rate, 'ceil')),
    text: sentence.text,
  }));
}

/** Plain text and SubRip (.srt) exports. */
export function transcriptText(transcript: Transcript): string {
  return `${sentences(transcript.words)
    .map((sentence) => sentence.text)
    .join('\n')}\n`;
}

function srtTime(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
}

export function transcriptSrt(transcript: Transcript): string {
  return sentences(transcript.words)
    .map(
      (sentence, i) =>
        `${String(i + 1)}\n${srtTime(sentence.from)} --> ${srtTime(sentence.to)}\n${sentence.text}\n`,
    )
    .join('\n');
}
