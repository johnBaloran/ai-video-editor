/**
 * Runs exports: builds the graph for a sequence, renders it in the job queue with progress and
 * cancel, and only ever writes the chosen output (via a `.partial` file renamed on success) and
 * LUT files in the project's cache. Source media is only read.
 */
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

import { appError } from '../../shared/errors';
import type { ExportSettings } from '../../shared/export/settings';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { mediaFacts } from '../../shared/timeline/media-facts';
import { getLut } from '../colour/lut-store';
import { runFfmpeg } from '../ffmpeg/run';
import type { JobQueue } from '../jobs/job-queue';
import type { MediaTools } from '../media/media-service';
import { getDerived, getMediaRecord } from '../media/media-repository';
import type { ProjectService } from '../project/project-service';
import { buildExportGraph } from './graph';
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

export class ExportService {
  constructor(private readonly deps: ExportDeps) {}

  /** Queues an export of a sequence to `output` (a path the user chose in a save dialog). */
  start(sequenceId: string, settings: ExportSettings, output: string): Result<string> {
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
    if (sequence.clips.length === 0) {
      return err(appError('VALIDATION', 'The sequence is empty — there is nothing to export'));
    }
    const media = new Map<string, ExportMedia>();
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
      media.set(record.id, {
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
        const render = async (encoder: 'hardware' | 'software'): Promise<Result<void>> => {
          const graph = buildExportGraph({
            sequence,
            media,
            settings,
            output: partial,
            lutDir,
            luts: (lutId) => getLut(db, lutId),
            encoder,
          });
          for (const file of graph.files) {
            mkdirSync(dirname(file.path), { recursive: true });
            writeFileSync(file.path, file.content);
          }
          return runFfmpeg(tools.value.ffmpeg, graph.args, 'Export', {
            signal: context.signal,
            durationUs: Math.round(graph.durationSeconds * 1_000_000),
            onProgress: (fraction) => {
              context.progress(fraction);
            },
          });
        };
        try {
          // VideoToolbox first; the software encoder if the hardware one can't do it.
          let result = await render('hardware');
          if (!result.ok && !context.signal.aborted) {
            rmSync(partial, { force: true });
            result = await render('software');
          }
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
