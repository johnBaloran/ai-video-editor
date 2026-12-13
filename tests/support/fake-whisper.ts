/**
 * A stand-in for whisper.cpp's whisper-cli in tests: same arguments, prints progress, and writes
 * the same JSON shape with a fixed transcript (word timings in hundredths, as whisper-cli does).
 * With FAKE_WHISPER_ARGS set, it also writes the arguments it got to that file.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';

/** The words it "hears": [text, from ms, to ms]. */
export const FAKE_WORDS: readonly (readonly [string, number, number])[] = [
  ['Hello', 100, 400],
  ['and', 400, 600],
  ['welcome', 600, 1000],
  ['back', 1000, 1400],
  ['.', 1400, 1400],
  ['[Music]', 1500, 2500],
  ['Um,', 3000, 3400],
  ['today', 3500, 3900],
  ['we', 3900, 4000],
  ['make', 4000, 4300],
  ['coffee.', 4300, 4900],
];

export function fakeWhisperPath(): string {
  const dir = join(tmpdir(), 'ave-fake-whisper');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'whisper-cli');
  const transcription = FAKE_WORDS.map(([text, from, to]) => ({
    offsets: { from, to },
    text: ` ${text}`,
  }));
  writeFileSync(
    path,
    [
      '#!/usr/bin/env node',
      "const { writeFileSync } = require('node:fs');",
      'const args = process.argv.slice(2);',
      "const out = args[args.indexOf('-of') + 1];",
      'if (process.env.FAKE_WHISPER_ARGS) writeFileSync(process.env.FAKE_WHISPER_ARGS, JSON.stringify(args));',
      "process.stderr.write('whisper_print_progress_callback: progress =  50%\\n');",
      `writeFileSync(out + '.json', JSON.stringify({ result: { language: 'en' }, transcription: ${JSON.stringify(transcription)} }));`,
      "process.stderr.write('whisper_print_progress_callback: progress = 100%\\n');",
      '',
    ].join('\n'),
  );
  chmodSync(path, 0o755);
  return path;
}

export function fakeTranscriber(): Result<{ whisper: string; model: string; modelId: string }> {
  return ok({ whisper: fakeWhisperPath(), model: '/dev/null', modelId: 'test' });
}
