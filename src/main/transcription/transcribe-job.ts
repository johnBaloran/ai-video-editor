/**
 * Transcribing a clip: FFmpeg extracts its sound as 16 kHz mono (what Whisper expects), then
 * whisper-cli transcribes it with word timings. Its JSON output is checked and cleaned:
 * punctuation joins its word, and non-speech tags like "[Music]" are dropped.
 */
import type { TranscriptionLanguage } from '../../shared/transcription';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { z } from 'zod';

import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { Transcript, TranscriptWord } from '../../shared/transcript';
import { runFfmpeg } from '../ffmpeg/run';

export function speechArgs(source: string, wav: string): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-i',
    source,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-c:a',
    'pcm_s16le',
    '-y',
    wav,
  ];
}

/**
 * Whole words (-ml 1 -sow), full JSON with timings, progress on stderr; the clip's language (or
 * auto-detect) and an optional starting hint (Taglish, vocabulary).
 */
export function whisperArgs(
  model: string,
  wav: string,
  outBase: string,
  speech: { readonly language: string; readonly prompt: string | null } = {
    language: 'auto',
    prompt: null,
  },
): string[] {
  return [
    ...['-m', model, '-f', wav, '-ojf', '-of', outBase, '-ml', '1', '-sow'],
    ...['-l', speech.language, '-pp'],
    ...(speech.prompt === null ? [] : ['--prompt', speech.prompt]),
  ];
}

const WhisperJsonSchema = z.object({
  result: z.object({ language: z.string().optional() }).optional(),
  transcription: z.array(
    z.object({
      offsets: z.object({ from: z.number(), to: z.number() }),
      text: z.string(),
    }),
  ),
});

/** Words from whisper-cli's JSON (null if it isn't what whisper-cli writes). */
export function parseWhisperJson(
  json: unknown,
): { language: string | null; words: TranscriptWord[] } | null {
  const parsed = WhisperJsonSchema.safeParse(json);
  if (!parsed.success) {
    return null;
  }
  const words: TranscriptWord[] = [];
  for (const segment of parsed.data.transcription) {
    const text = segment.text.trim();
    if (text.length === 0 || /^[[(].*[\])]$/.test(text)) {
      continue; // nothing said, or a tag like [Music] / (laughs)
    }
    const from = Math.max(0, Math.round(segment.offsets.from));
    const to = Math.max(from, Math.round(segment.offsets.to));
    const previous = words[words.length - 1];
    if (/^[\p{P}]+$/u.test(text) && previous !== undefined) {
      words[words.length - 1] = { ...previous, text: `${previous.text}${text}`.slice(0, 80) };
      continue;
    }
    words.push({ text: text.slice(0, 80), from, to });
  }
  const language = parsed.data.result?.language ?? null;
  return { language: language === null ? null : language.slice(0, 10), words };
}

/** "whisper_print_progress_callback: progress =  42%" → 0.42. */
export function parseWhisperProgress(line: string): number | null {
  const match = /progress\s*=\s*(\d+)%/.exec(line);
  return match?.[1] === undefined ? null : Math.min(1, Number(match[1]) / 100);
}

export async function transcribe(options: {
  readonly ffmpeg: string;
  readonly whisper: string;
  readonly model: string;
  readonly modelId: string;
  readonly source: string;
  /** Whisper's language and hint (see whisperLanguage). */
  readonly speech: { readonly language: string; readonly prompt: string | null };
  /** The clip's language setting, recorded with the transcript. */
  readonly setting: TranscriptionLanguage;
  /** Scratch folder for this job (removed afterwards). */
  readonly workDir: string;
  readonly signal: AbortSignal;
  readonly onProgress: (fraction: number) => void;
}): Promise<Result<Transcript>> {
  mkdirSync(options.workDir, { recursive: true });
  const wav = join(options.workDir, 'speech.wav');
  const outBase = join(options.workDir, 'transcript');
  try {
    const extracted = await runFfmpeg(
      options.ffmpeg,
      speechArgs(options.source, wav),
      'Extracting speech',
      {
        signal: options.signal,
        durationUs: 0,
        onProgress: () => undefined,
      },
    );
    if (!extracted.ok) {
      return extracted;
    }
    options.onProgress(0.05);
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(
        options.whisper,
        whisperArgs(options.model, wav, outBase, options.speech),
        {
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      );
      const abort = (): void => {
        child.kill('SIGKILL');
      };
      options.signal.addEventListener('abort', abort, { once: true });
      let buffered = '';
      child.stderr.on('data', (chunk: Buffer) => {
        buffered += chunk.toString();
        const lines = buffered.split('\n');
        buffered = lines.pop() ?? '';
        for (const line of lines) {
          const progress = parseWhisperProgress(line);
          if (progress !== null) {
            options.onProgress(0.05 + progress * 0.9);
          }
        }
      });
      child.on('close', (exit) => {
        options.signal.removeEventListener('abort', abort);
        resolve(exit);
      });
      child.on('error', () => {
        resolve(-1);
      });
    });
    if (options.signal.aborted) {
      return err(appError('CANCELLED', 'Transcription was cancelled'));
    }
    if (code !== 0) {
      return err(appError('INTERNAL', 'whisper.cpp couldn’t transcribe this clip'));
    }
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(`${outBase}.json`, 'utf8'));
    } catch {
      return err(appError('INTERNAL', 'whisper.cpp’s output couldn’t be read'));
    }
    const words = parseWhisperJson(json);
    if (words === null) {
      return err(appError('INTERNAL', 'whisper.cpp’s output wasn’t in the expected form'));
    }
    options.onProgress(1);
    return ok({
      version: 1,
      language: words.language,
      setting: options.setting,
      model: options.modelId,
      words: words.words,
    });
  } finally {
    rmSync(options.workDir, { recursive: true, force: true });
  }
}
