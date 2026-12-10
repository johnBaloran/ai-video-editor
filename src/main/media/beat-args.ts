/** FFmpeg arguments that decode a file's sound to mono 32-bit float PCM for the beat tracker. */
import { BEAT_SAMPLE_RATE } from './beats';

export function beatDecodeArgs(source: string): string[] {
  return ['-i', source, '-vn', '-ac', '1', '-ar', String(BEAT_SAMPLE_RATE), '-f', 'f32le', '-'];
}
