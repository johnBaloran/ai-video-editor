/**
 * A clip's transcript: every word with its time (milliseconds of source time), grouped into
 * sentences for reading and searching. Filler words are recognised for rough cuts.
 */
import { TranscriptionLanguageSchema } from './transcription';
import { z } from 'zod';

import type { FootageNote } from './analysis/search';
import type { Rational } from './time';

export const TranscriptWordSchema = z
  .object({
    text: z.string().min(1).max(80),
    /** Milliseconds from the start of the source. */
    from: z.number().int().min(0),
    to: z.number().int().min(0),
    /** Changed from Whisper's text: by the user by hand, or by an approved Claude fix. */
    edited: z.enum(['hand', 'ai']).optional(),
  })
  .readonly();
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;

export const TranscriptSchema = z
  .object({
    version: z.literal(1),
    /** Detected language code (e.g. "en"), when known. */
    language: z.string().max(10).nullable(),
    /** The clip's language setting when it was transcribed (absent in older transcripts). */
    setting: TranscriptionLanguageSchema.optional(),
    model: z.string().max(40),
    words: z.array(TranscriptWordSchema).max(200_000).readonly(),
    /** Whisper's own words, kept for comparison and to go back to (set by the first correction). */
    original: z.array(TranscriptWordSchema).max(200_000).readonly().optional(),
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

/**
 * The transcript with `count` words from `start` replaced by `text` (a corrected sentence).
 * Same number of words: each keeps its timing. Otherwise the span's time is shared out by word
 * length. Empty text removes those words. Null if the range or text isn't usable.
 */
export function correctWords(
  transcript: Transcript,
  start: number,
  count: number,
  text: string,
  by: 'hand' | 'ai' = 'hand',
): Transcript | null {
  const old = transcript.words.slice(start, start + count);
  const first = old[0];
  const last = old[old.length - 1];
  if (count < 1 || first === undefined || last === undefined || old.length !== count) {
    return null;
  }
  const replacements = text
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word) => word.slice(0, 80));
  if (replacements.length > 200) {
    return null;
  }
  let words: TranscriptWord[];
  if (replacements.length === old.length) {
    words = old.map((word, i) => {
      const next = replacements[i] ?? word.text;
      return next === word.text ? word : { ...word, text: next, edited: by };
    });
  } else {
    const span = last.to - first.from;
    const letters = replacements.reduce((sum, word) => sum + word.length, 0);
    let at = first.from;
    words = replacements.map((word, i) => {
      const to =
        i === replacements.length - 1
          ? last.to
          : Math.round(at + (span * word.length) / Math.max(1, letters));
      const timed: TranscriptWord = { text: word, from: at, to: Math.max(at, to), edited: by };
      at = timed.to;
      return timed;
    });
  }
  return {
    ...transcript,
    // Whisper's words are kept from the first correction on.
    original: transcript.original ?? transcript.words,
    words: [
      ...transcript.words.slice(0, start),
      ...words,
      ...transcript.words.slice(start + count),
    ],
  };
}

/**
 * Why Claude's fix to these words can't be applied (null when it can): the words must still read
 * `before`, and none may have been corrected by the user.
 */
export function fixProblem(
  transcript: Transcript,
  start: number,
  count: number,
  before: string,
): string | null {
  const words = transcript.words.slice(start, start + count);
  if (count < 1 || words.length !== count) {
    return 'Those words aren’t in the transcript';
  }
  if (words.map((word) => word.text).join(' ') !== before.replace(/\s+/g, ' ').trim()) {
    return 'The transcript has changed there since — read it again';
  }
  return editedByHand(transcript, start, count)
    ? 'The user corrected that sentence by hand — leave it'
    : null;
}

/** Whether the user corrected any of these words by hand (Claude may not change them). */
export function editedByHand(transcript: Transcript, start: number, count: number): boolean {
  return transcript.words.slice(start, start + count).some((word) => word.edited === 'hand');
}

/** Whisper's words for the time these words cover (null if nothing was corrected yet). */
function whisperWords(
  transcript: Transcript,
  start: number,
  count: number,
): TranscriptWord[] | null {
  const words = transcript.words.slice(start, start + count);
  const first = words[0];
  const last = words[words.length - 1];
  if (transcript.original === undefined || first === undefined || last === undefined) {
    return null;
  }
  return transcript.original.filter((word) => word.from >= first.from && word.to <= last.to);
}

/** Whisper's text for these words, when it differs from what's there now. */
export function whisperText(transcript: Transcript, start: number, count: number): string | null {
  const original = whisperWords(transcript, start, count);
  const now = transcript.words.slice(start, start + count);
  if (original === null) {
    return null;
  }
  const text = original.map((word) => word.text).join(' ');
  return text === now.map((word) => word.text).join(' ') ? null : text;
}

/** These words put back to Whisper's version (null when there's nothing to go back to). */
export function restoreWhisper(
  transcript: Transcript,
  start: number,
  count: number,
): Transcript | null {
  const original = whisperWords(transcript, start, count);
  if (original === null || original.length === 0) {
    return null;
  }
  return {
    ...transcript,
    words: [
      ...transcript.words.slice(0, start),
      ...original,
      ...transcript.words.slice(start + count),
    ],
  };
}
