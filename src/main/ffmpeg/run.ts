/**
 * Runs an FFmpeg process (argument array, never a shell) with progress and cancellation.
 * Progress comes from `-progress pipe:1`, so callers must not use stdout for media output —
 * use runFfmpegToStream for that.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';

import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';

const STDERR_TAIL_BYTES = 4_000;
const KILL_GRACE_MS = 3_000;

export interface RunOptions {
  readonly signal: AbortSignal;
  /** Total duration of the output in µs, to turn out_time_us into 0–1 progress. */
  readonly durationUs?: number;
  readonly onProgress?: (fraction: number) => void;
}

/** Parses "out_time_us=1234567" lines from -progress output. */
export function parseProgressLine(line: string): number | null {
  const match = /^out_time_us=(\d+)$/.exec(line.trim());
  return match?.[1] === undefined ? null : Number(match[1]);
}

function terminate(child: ChildProcess): void {
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      child.kill('SIGKILL');
    }
  }, KILL_GRACE_MS);
  timer.unref();
}

function lastLines(text: string): string {
  return text.trim().split('\n').slice(-3).join(' ').trim();
}

interface SpawnOutcome {
  readonly code: number | null;
  readonly stderr: string;
}

function spawnWith(
  binary: string,
  args: readonly string[],
  signal: AbortSignal,
  onStdout: (chunk: Buffer) => void,
): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    const onAbort = (): void => {
      terminate(child);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', onStdout);
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL_BYTES);
    });
    child.on('error', (error) => {
      signal.removeEventListener('abort', onAbort);
      resolve({ code: -1, stderr: error.message });
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      resolve({ code, stderr });
    });
  });
}

function outcomeToResult(outcome: SpawnOutcome, signal: AbortSignal, what: string): Result<void> {
  if (signal.aborted) {
    return err(appError('CANCELLED', `${what} was cancelled`));
  }
  if (outcome.code !== 0) {
    const detail = lastLines(outcome.stderr);
    return err(appError('IO', `${what} failed: ${detail === '' ? 'unknown error' : detail}`));
  }
  return ok(undefined);
}

export async function runFfmpeg(
  ffmpegPath: string,
  args: readonly string[],
  what: string,
  options: RunOptions,
): Promise<Result<void>> {
  if (options.signal.aborted) {
    return err(appError('CANCELLED', `${what} was cancelled`));
  }
  let buffered = '';
  const outcome = await spawnWith(
    ffmpegPath,
    ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', '-progress', 'pipe:1', ...args],
    options.signal,
    (chunk) => {
      buffered += chunk.toString('utf8');
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        const outTime = parseProgressLine(line);
        if (outTime !== null && options.durationUs !== undefined && options.durationUs > 0) {
          options.onProgress?.(Math.min(1, outTime / options.durationUs));
        }
      }
    },
  );
  return outcomeToResult(outcome, options.signal, what);
}

/** Runs FFmpeg writing raw output to stdout and streams it to `onData` (e.g. PCM for waveforms). */
export async function runFfmpegToStream(
  ffmpegPath: string,
  args: readonly string[],
  what: string,
  signal: AbortSignal,
  onData: (chunk: Buffer) => void,
): Promise<Result<void>> {
  if (signal.aborted) {
    return err(appError('CANCELLED', `${what} was cancelled`));
  }
  const outcome = await spawnWith(
    ffmpegPath,
    ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'error', ...args],
    signal,
    onData,
  );
  return outcomeToResult(outcome, signal, what);
}
