import { describe, expect, it } from 'vitest';

import {
  parseWhisperJson,
  parseWhisperProgress,
} from '../../src/main/transcription/transcribe-job';
import type { Transcript } from '../../src/shared/transcript';
import {
  correctWords,
  editedByHand,
  fixProblem,
  isFiller,
  restoreWhisper,
  sentences,
  transcriptNotes,
  transcriptSrt,
  transcriptText,
  whisperText,
} from '../../src/shared/transcript';

const transcript: Transcript = {
  version: 1,
  language: 'en',
  model: 'test',
  words: [
    { text: 'Hello', from: 0, to: 400 },
    { text: 'there.', from: 400, to: 900 },
    { text: 'Um,', from: 1000, to: 1300 },
    { text: 'so', from: 1300, to: 1500 },
    // a long pause: a new sentence, even without punctuation
    { text: 'coffee', from: 3000, to: 3500 },
    { text: 'time', from: 3500, to: 3900 },
  ],
};

describe('transcripts', () => {
  it('groups words into sentences at punctuation and long pauses', () => {
    expect(sentences(transcript.words).map((s) => [s.text, s.from, s.to])).toEqual([
      ['Hello there.', 0, 900],
      ['Um, so', 1000, 1500],
      ['coffee time', 3000, 3900],
    ]);
  });

  it('recognises filler words, not words that carry meaning', () => {
    for (const word of ['um', 'Um,', 'uh…', 'Erm.', 'hmm']) {
      expect(isFiller(word), word).toBe(true);
    }
    for (const word of ['like', 'so', 'umbrella', 'ah-ha', 'Hello']) {
      expect(isFiller(word), word).toBe(false);
    }
  });

  it('makes search notes in source frames, and text and .srt exports', () => {
    expect(transcriptNotes(transcript, { num: 25, den: 1 })).toEqual([
      { from: 0, to: 23, text: 'Hello there.' },
      { from: 25, to: 38, text: 'Um, so' },
      { from: 75, to: 98, text: 'coffee time' },
    ]);
    expect(transcriptText(transcript)).toBe('Hello there.\nUm, so\ncoffee time\n');
    expect(transcriptSrt(transcript)).toContain('1\n00:00:00,000 --> 00:00:00,900\nHello there.\n');
    expect(transcriptSrt(transcript)).toContain('3\n00:00:03,000 --> 00:00:03,900\ncoffee time\n');
  });
});

describe('reading whisper-cli output', () => {
  it('joins punctuation to its word and drops non-speech tags', () => {
    const parsed = parseWhisperJson({
      result: { language: 'en' },
      transcription: [
        { offsets: { from: 0, to: 60 }, text: '' },
        { offsets: { from: 60, to: 320 }, text: ' Hello' },
        { offsets: { from: 320, to: 320 }, text: '.' },
        { offsets: { from: 400, to: 900 }, text: ' [Music]' },
        { offsets: { from: 900, to: 1200 }, text: ' (laughs)' },
        { offsets: { from: 1200, to: 1500 }, text: ' Bye' },
      ],
    });
    expect(parsed).toEqual({
      language: 'en',
      words: [
        { text: 'Hello.', from: 60, to: 320 },
        { text: 'Bye', from: 1200, to: 1500 },
      ],
    });
    expect(parseWhisperJson({ something: 'else' })).toBeNull();
  });

  it('reads progress lines', () => {
    expect(parseWhisperProgress('whisper_print_progress_callback: progress =  42%')).toBe(0.42);
    expect(parseWhisperProgress('whisper_init: loading model')).toBeNull();
  });
});

describe('correcting a transcript', () => {
  it('keeps each word’s timing when the number of words is the same', () => {
    const fixed = correctWords(transcript, 0, 2, 'Hello Lisbon.');
    expect(fixed?.words.slice(0, 2)).toEqual([
      { text: 'Hello', from: 0, to: 400 },
      { text: 'Lisbon.', from: 400, to: 900, edited: 'hand' },
    ]);
    expect(fixed?.words.slice(2)).toEqual(transcript.words.slice(2));
  });

  it('shares the time out by word length when the count changes, and removes on empty text', () => {
    const fixed = correctWords(transcript, 0, 2, 'Hi there everyone.');
    expect(fixed?.words.slice(0, 3)).toEqual([
      { text: 'Hi', from: 0, to: 113, edited: 'hand' },
      { text: 'there', from: 113, to: 394, edited: 'hand' },
      { text: 'everyone.', from: 394, to: 900, edited: 'hand' },
    ]);
    expect(fixed?.words).toHaveLength(7);
    expect(correctWords(transcript, 2, 2, '   ')?.words.map((w) => w.text)).toEqual([
      'Hello',
      'there.',
      'coffee',
      'time',
    ]);
    expect(correctWords(transcript, 5, 3, 'out of range')).toBeNull();
  });

  it('keeps Whisper’s words, marks who corrected what, and can go back', () => {
    const byClaude = correctWords(transcript, 4, 2, 'kape time', 'ai');
    expect(byClaude?.original).toEqual(transcript.words);
    expect(byClaude?.words[4]).toMatchObject({ text: 'kape', edited: 'ai' });
    expect(byClaude?.words[5]?.edited).toBeUndefined(); // unchanged word stays Whisper's
    const byHand = byClaude === null ? null : correctWords(byClaude, 0, 2, 'Hello Lisbon.');
    if (byHand === null) {
      throw new Error('correction failed');
    }
    expect(byHand.original).toEqual(transcript.words); // still the very first version
    expect(editedByHand(byHand, 0, 2)).toBe(true);
    expect(editedByHand(byHand, 4, 2)).toBe(false);
    expect(whisperText(byHand, 0, 2)).toBe('Hello there.');
    expect(whisperText(byHand, 2, 2)).toBeNull(); // not corrected
    // Claude may only change words that still read as it expects, and never hand corrections.
    expect(fixProblem(byHand, 0, 2, 'Hello Lisbon.')).toMatch(/by hand/);
    expect(fixProblem(byHand, 2, 2, 'Um, so')).toBeNull();
    expect(fixProblem(byHand, 2, 2, 'Um so')).toMatch(/changed/);
    expect(fixProblem(byHand, 5, 4, 'x')).toMatch(/aren’t/);
    const restored = restoreWhisper(byHand, 0, 2);
    expect(restored?.words.slice(0, 2)).toEqual(transcript.words.slice(0, 2));
    expect(restoreWhisper(transcript, 0, 2)).toBeNull();
    // Restoring a sentence whose word count changed puts back Whisper's words for that time.
    const longer = correctWords(transcript, 0, 2, 'Hello there, everyone.');
    expect(longer === null ? null : restoreWhisper(longer, 0, 3)?.words).toEqual(transcript.words);
  });
});
