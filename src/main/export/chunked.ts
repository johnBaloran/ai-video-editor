/**
 * Renders an export in cached picture chunks plus one sound pass, joined without re-encoding.
 * Only chunks whose fingerprint isn't in the cache are rendered (see segments.ts).
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import type { LutSource } from '../../shared/colour/grade';
import type { ExportSettings } from '../../shared/export/settings';
import type { SequenceTimeline } from '../../shared/model/timeline';
import type { Result } from '../../shared/result';
import { err, ok } from '../../shared/result';
import { appError } from '../../shared/errors';
import { buildExportGraph } from './graph';
import type { ExportMedia } from './graph';
import { chunkBoundaries, chunkKey, windowSequence } from './segments';

/** Runs FFmpeg with `args` (progress 0–1 for this step), e.g. runFfmpeg bound to a job. */
export type RunStep = (
  args: readonly string[],
  durationSeconds: number,
  onProgress: (fraction: number) => void,
) => Promise<Result<void>>;

export interface ChunkedInput {
  readonly sequence: SequenceTimeline;
  /** Media for the export, each with a fingerprint that changes when its file changes. */
  readonly media: ReadonlyMap<string, ExportMedia & { readonly fingerprint: string }>;
  readonly settings: ExportSettings;
  readonly output: string;
  /** Rendered chunks, kept between exports. */
  readonly cacheDir: string;
  /** Scratch space for this export (LUT files, sound, the join list). */
  readonly workDir: string;
  readonly luts?: LutSource;
  /** Each text item's ffconcat list (from writeTextFrames). */
  readonly texts: ReadonlyMap<string, string>;
  /** Person-mask videos by maskKey. */
  readonly masks?: ReadonlyMap<string, string>;
  readonly run: RunStep;
  readonly onProgress: (fraction: number) => void;
}

export interface ChunkedResult {
  readonly rendered: number;
  readonly reused: number;
}

const ID_FIELDS = new Set(['id', 'sequenceId', 'trackId', 'mediaId', 'linkId']);

/** A record without its ids (they don't change what it looks like). */
function withoutIds(record: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !ID_FIELDS.has(key)));
}

/** Keeps the cache to its newest files. */
const KEEP_CHUNKS = 400;

export async function renderChunked(input: ChunkedInput): Promise<Result<ChunkedResult>> {
  const { sequence, settings } = input;
  const rate = sequence.sequence.frameRate;
  const fps = rate.num / rate.den;
  const lookup = (id: string): ExportMedia['facts'] | undefined => input.media.get(id)?.facts;
  const cuts = chunkBoundaries(sequence);
  mkdirSync(input.cacheDir, { recursive: true });
  mkdirSync(input.workDir, { recursive: true });

  /** Hash of a text item's pictures, so changed text means a changed chunk. */
  const textHash = (id: string): string => {
    const list = input.texts.get(id);
    if (list === undefined) {
      return '';
    }
    const hash = createHash('sha256').update(readFileSync(list));
    for (const name of readdirSync(dirname(list))
      .filter((file) => file.endsWith('.png'))
      .sort()) {
      hash.update(readFileSync(join(dirname(list), name)));
    }
    return hash.digest('hex');
  };

  for (const encoder of ['hardware', 'software'] as const) {
    const chunks = cuts.slice(0, -1).map((from, index) => {
      const to = cuts[index + 1] ?? from;
      const window = windowSequence(sequence, from, to, lookup);
      // Only what affects the pictures: no ids, so re-placing a clip unchanged keeps its cache.
      const trackIndex = (trackId: string): string => {
        const track = sequence.tracks.find((candidate) => candidate.id === trackId);
        return track === undefined ? '?' : `${String(track.index)}${track.hidden ? 'h' : ''}`;
      };
      const key = chunkKey({
        version: 1,
        size: [sequence.sequence.width, sequence.sequence.height],
        rate: sequence.sequence.frameRate,
        clips: window.sequence.clips.map((clip) => ({
          ...withoutIds(clip),
          track: trackIndex(clip.trackId),
          media: input.media.get(clip.mediaId)?.fingerprint ?? clip.mediaId,
        })),
        texts: window.sequence.texts.map((text) => ({
          ...withoutIds(text),
          track: trackIndex(text.trackId),
          offset: window.textOffsets.get(text.id) ?? 0,
          pictures: textHash(text.id),
        })),
        settings,
        encoder,
      });
      return { from, to, window, path: join(input.cacheDir, `${key}.mp4`) };
    });
    const missing = chunks.filter((chunk) => !existsSync(chunk.path));
    // Reused chunks count as recently used, so pruning keeps them.
    const now = new Date();
    for (const chunk of chunks) {
      if (existsSync(chunk.path)) {
        utimesSync(chunk.path, now, now);
      }
    }
    const steps = missing.length + 2;
    let done = 0;
    let failed = false;
    for (const chunk of missing) {
      const partial = `${chunk.path}.partial.mp4`;
      const graph = buildExportGraph({
        sequence: chunk.window.sequence,
        media: input.media,
        settings,
        output: partial,
        lutDir: join(input.workDir, 'luts'),
        encoder,
        texts: input.texts,
        textOffsets: chunk.window.textOffsets,
        parts: 'video',
        ...(input.masks === undefined ? {} : { masks: input.masks }),
        ...(input.luts === undefined ? {} : { luts: input.luts }),
      });
      writeFiles(graph.files);
      const result = await input.run(graph.args, (chunk.to - chunk.from) / fps, (fraction) => {
        input.onProgress((done + fraction) / steps);
      });
      if (!result.ok) {
        rmSync(partial, { force: true });
        if (result.error.code === 'CANCELLED') {
          return result;
        }
        failed = true;
        break;
      }
      renameSync(partial, chunk.path);
      done++;
    }
    if (failed) {
      continue; // try again with the software encoder (chunks from one encoder only)
    }
    // The sound, in one pass over the whole timeline.
    const audioPath = join(input.workDir, 'sound.mp4');
    const sound = buildExportGraph({
      sequence,
      media: input.media,
      settings,
      output: audioPath,
      lutDir: join(input.workDir, 'luts'),
      encoder,
      parts: 'audio',
    });
    const soundResult = await input.run(sound.args, sound.durationSeconds, (fraction) => {
      input.onProgress((done + fraction) / steps);
    });
    if (!soundResult.ok) {
      return soundResult;
    }
    done++;
    // Join the chunks and the sound without re-encoding.
    const list = join(input.workDir, 'chunks.ffconcat');
    writeFileSync(
      list,
      `ffconcat version 1.0\n${chunks.map((chunk) => `file '${chunk.path.replace(/'/g, "'\\\\''")}'`).join('\n')}\n`,
    );
    const joined = await input.run(
      [
        ...['-f', 'concat', '-safe', '0', '-i', list, '-i', audioPath],
        ...['-map', '0:v', '-map', '1:a', '-c', 'copy', '-movflags', '+faststart'],
        ...['-f', settings.container, '-y', input.output],
      ],
      cuts[cuts.length - 1] === undefined ? 1 : (cuts[cuts.length - 1] ?? 0) / fps,
      (fraction) => {
        input.onProgress((done + fraction) / steps);
      },
    );
    if (!joined.ok) {
      return joined;
    }
    prune(input.cacheDir);
    input.onProgress(1);
    return ok({ rendered: missing.length, reused: chunks.length - missing.length });
  }
  return err(appError('INTERNAL', 'Export failed with both the hardware and software encoders'));
}

function writeFiles(files: readonly { readonly path: string; readonly content: string }[]): void {
  for (const file of files) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.content);
  }
}

function prune(cacheDir: string): void {
  const files = readdirSync(cacheDir)
    .filter((name) => name.endsWith('.mp4') && !name.includes('.partial'))
    .map((name) => ({ path: join(cacheDir, name), time: statSync(join(cacheDir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const file of files.slice(KEEP_CHUNKS)) {
    rmSync(file.path, { force: true });
  }
}
