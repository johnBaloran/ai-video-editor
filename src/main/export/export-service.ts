/**
 * Runs exports: builds the graph for a sequence, renders it in the job queue with progress and
 * cancel, and only ever writes the chosen output (via a `.partial` file renamed on success) and
 * LUT files in the project's cache. Source media is only read.
 */
import { prepareMaskVideos } from './mask-video';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

import { appError } from '../../shared/errors';
import type { ExportSettings, TextFrames } from '../../shared/export/settings';
import type { TextItem } from '../../shared/model/timeline';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { mediaFacts } from '../../shared/timeline/media-facts';
import { getLut } from '../colour/lut-store';
import { runFfmpeg } from '../ffmpeg/run';
import type { JobQueue } from '../jobs/job-queue';
import type { MediaTools } from '../media/media-service';
import { getDerived, getMediaRecord } from '../media/media-repository';
import type { ProjectService } from '../project/project-service';
import { renderChunked } from './chunked';
import type { ExportMedia } from './graph';

export interface ExportDeps {
  readonly projects: ProjectService;
  readonly jobs: JobQueue;
  readonly tools: () => Promise<Result<MediaTools>>;
  /** Told when an export finishes (the output path) — e.g. to offer "Show in Finder". */
  readonly onFinished: (output: string) => void;
}

/** The partial file beside the output: same folder, `name.partial.ext`. */
export function partialPath(output: string): string {
  const extension = extname(output);
  return join(dirname(output), `${basename(output, extension)}.partial${extension}`);
}

/**
 * Writes each text item's pictures and an ffconcat list timing them (each shows until the next
 * change, the last until the item ends). Returns the list for each text item.
 */
export function writeTextFrames(
  dir: string,
  items: readonly TextItem[],
  texts: readonly TextFrames[],
  fps: number,
): Map<string, string> {
  const lists = new Map<string, string>();
  for (const text of texts) {
    const item = items.find((candidate) => candidate.id === text.id);
    if (item === undefined) {
      continue;
    }
    const folder = join(dir, text.id);
    mkdirSync(folder, { recursive: true });
    const lines = ['ffconcat version 1.0'];
    text.pngs.forEach((png, index) => {
      const name = `${String(index).padStart(5, '0')}.png`;
      writeFileSync(join(folder, name), png);
      const from = text.frames[index] ?? 0;
      const until = text.frames[index + 1] ?? item.duration;
      lines.push(`file '${name}'`, `duration ${((until - from) / fps).toFixed(6)}`);
    });
    // The concat demuxer needs the last file listed again to honour its duration.
    lines.push(`file '${String(text.pngs.length - 1).padStart(5, '0')}.png'`);
    const list = join(folder, 'frames.ffconcat');
    writeFileSync(list, `${lines.join('\n')}\n`);
    lists.set(text.id, list);
  }
  return lists;
}

export class ExportService {
  constructor(private readonly deps: ExportDeps) {}

  /** Queues an export of a sequence to `output` (a path the user chose in a save dialog). */
  start(
    sequenceId: string,
    settings: ExportSettings,
    output: string,
    texts: readonly TextFrames[] = [],
  ): Result<string> {
    const target = this.deps.projects.currentTarget();
    if (target === null) {
      return err(appError('VALIDATION', 'No project is open'));
    }
    const sequence = this.deps.projects
      .timeline()
      .sequences.find((candidate) => candidate.sequence.id === sequenceId);
    if (sequence === undefined) {
      return err(appError('NOT_FOUND', 'That sequence is no longer in the project'));
    }
    if (sequence.clips.length === 0 && sequence.texts.length === 0) {
      return err(appError('VALIDATION', 'The sequence is empty — there is nothing to export'));
    }
    const media = new Map<string, ExportMedia & { readonly fingerprint: string }>();
    const maskFiles = new Map<string, { path: string; version: string }>();
    for (const clip of sequence.clips) {
      if (media.has(clip.mediaId)) {
        continue;
      }
      const record = getMediaRecord(target.db, clip.mediaId);
      const facts =
        record === undefined ? undefined : mediaFacts(record.id, record.info, record.role);
      if (record?.status !== 'online' || facts === undefined) {
        return err(
          appError(
            'VALIDATION',
            `${record?.fileName ?? 'A clip'}’s media is missing — relink it first`,
          ),
        );
      }
      const denoised = getDerived(target.db, record.id, 'denoised');
      const mask = getDerived(target.db, record.id, 'mask');
      if (mask?.status === 'ready' && mask.file !== null) {
        maskFiles.set(record.id, { path: join(target.dir, mask.file), version: mask.updated_at });
      }
      media.set(record.id, {
        // Changes whenever the file (or its person masks) do, so cached chunks are re-rendered.
        fingerprint: `${record.contentHash}:${String(record.sizeBytes)}:${String(record.mtimeMs)}:${maskFiles.get(record.id)?.version ?? ''}`,
        path: record.path,
        denoisedPath:
          denoised?.status === 'ready' && denoised.file !== null
            ? join(target.dir, denoised.file)
            : null,
        info: record.info,
        facts,
      });
    }
    const dir = target.dir;
    const db = target.db;
    const id = this.deps.jobs.enqueue({
      kind: 'export',
      label: `Export · ${basename(output)}`,
      run: async (context) => {
        const tools = await this.deps.tools();
        if (!tools.ok) {
          return tools;
        }
        const partial = partialPath(output);
        const lutDir = join(dir, 'cache', 'export', String(Date.now()));
        const rate = sequence.sequence.frameRate;
        const textLists = writeTextFrames(
          join(lutDir, 'texts'),
          sequence.texts,
          texts,
          rate.num / rate.den,
        );
        try {
          const masks = await prepareMaskVideos({
            ffmpeg: tools.value.ffmpeg,
            sequence,
            maskFiles,
            cacheDir: join(dir, 'cache', 'export-masks'),
            signal: context.signal,
          });
          if (!masks.ok) {
            return masks;
          }
          // Picture in cached chunks (only changed ones re-render), sound in one pass, joined.
          const result = await renderChunked({
            sequence,
            media,
            settings,
            output: partial,
            cacheDir: join(dir, 'cache', 'render'),
            workDir: lutDir,
            luts: (lutId) => getLut(db, lutId),
            texts: textLists,
            masks: masks.value,
            run: (args, durationSeconds, onProgress) =>
              runFfmpeg(tools.value.ffmpeg, args, 'Export', {
                signal: context.signal,
                durationUs: Math.round(durationSeconds * 1_000_000),
                onProgress,
              }),
            onProgress: (fraction) => {
              context.progress(fraction);
            },
          });
          if (!result.ok) {
            return result;
          }
          if (existsSync(output)) {
            rmSync(output);
          }
          renameSync(partial, output);
          this.deps.onFinished(output);
          return ok(output);
        } finally {
          rmSync(partial, { force: true });
          rmSync(lutDir, { recursive: true, force: true });
        }
      },
    });
    return ok(id);
  }
}
