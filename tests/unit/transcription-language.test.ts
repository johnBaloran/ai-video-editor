import { describe, expect, it } from 'vitest';

import { whisperArgs } from '../../src/main/transcription/transcribe-job';
import { modelSupports, VOCABULARY_MAX, whisperLanguage } from '../../src/shared/transcription';

describe('transcription language', () => {
  it('tells Whisper the language, with a Taglish hint and the vocabulary', () => {
    expect(whisperLanguage('auto', '')).toEqual({ language: 'auto', prompt: null });
    expect(whisperLanguage('en', '')).toEqual({ language: 'en', prompt: null });
    expect(whisperLanguage('tl', '')).toEqual({ language: 'tl', prompt: null });
    const taglish = whisperLanguage('taglish', '');
    expect(taglish.language).toBe('tl');
    expect(taglish.prompt).toMatch(/Tagalog at English/);
    expect(whisperLanguage('en', '  Lisbon,\n Belém  ').prompt).toBe(
      'Names and words: Lisbon, Belém.',
    );
    const both = whisperLanguage('taglish', 'kuya, Jollibee');
    expect(both.prompt).toMatch(/Taglish.*Names and words: kuya, Jollibee\./);
    expect(whisperLanguage('auto', 'x'.repeat(2000)).prompt?.length).toBeLessThan(
      VOCABULARY_MAX + 30,
    );
  });

  it('passes the language and hint to whisper-cli as separate arguments', () => {
    const args = whisperArgs('m.bin', 'a.wav', 'out', {
      language: 'tl',
      prompt: 'Hint; with "quotes"',
    });
    expect(args).toContain('-l');
    expect(args[args.indexOf('-l') + 1]).toBe('tl');
    expect(args[args.indexOf('--prompt') + 1]).toBe('Hint; with "quotes"'); // one argument, no shell
    expect(whisperArgs('m.bin', 'a.wav', 'out')).not.toContain('--prompt');
  });

  it('refuses Tagalog on English-only models', () => {
    expect(modelSupports('base.en', 'taglish')).toBe(false);
    expect(modelSupports('base.en', 'tl')).toBe(false);
    expect(modelSupports('base.en', 'en')).toBe(true);
    expect(modelSupports('large-v3-turbo', 'taglish')).toBe(true);
    expect(modelSupports('large-v3-turbo-q5_0', 'taglish')).toBe(true);
  });
});
