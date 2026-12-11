/**
 * AI features in main: they run only when AI is on, a key is saved and the user asked. Replies
 * are checked data; they never run anything or change the timeline.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DESCRIPTION_MAX } from '../../shared/ai/describe';
import { FootageAnalysisSchema } from '../../shared/analysis/shots';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { transaction } from '../db/sqlite';
import type { JobQueue } from '../jobs/job-queue';
import { getDerived, getMediaRecord } from '../media/media-repository';
import type { MediaTools } from '../media/media-service';
import type { ProjectService } from '../project/project-service';
import { editDescription, replaceNotes } from '../search/footage-notes';
import type { ApiKeyStore } from './api-key-store';
import type { ClaudeClient } from './claude-client';
import { describeShots } from './describe-shots';

export interface AiServiceDeps {
  readonly projects: ProjectService;
  readonly jobs: JobQueue;
  readonly tools: () => Promise<Result<MediaTools>>;
  readonly keys: ApiKeyStore;
  readonly client: ClaudeClient;
  readonly onNotesChanged: (mediaId: string) => void;
}

export class AiService {
  constructor(private readonly deps: AiServiceDeps) {}

  /** Queues describing a clip's analysed shots with Claude. */
  async describeShots(mediaId: string): Promise<Result<null>> {
    const status = await this.deps.keys.status();
    if (!status.enabled) {
      return err(appError('VALIDATION', 'Turn on AI features in Settings first'));
    }
    if (!status.hasKey) {
      return err(appError('VALIDATION', 'Add your Claude API key in Settings first'));
    }
    const target = this.deps.projects.currentTarget();
    const record = target === null ? undefined : getMediaRecord(target.db, mediaId);
    const shots = target === null ? undefined : getDerived(target.db, mediaId, 'shots');
    if (target === null || record === undefined) {
      return err(appError('NOT_FOUND', 'That media is no longer in the project'));
    }
    if (shots?.status !== 'ready' || shots.file === null || record.info.video === null) {
      return err(appError('VALIDATION', 'Analyse this clip’s shots first'));
    }
    const parsed = FootageAnalysisSchema.safeParse(
      JSON.parse(readFileSync(join(target.dir, shots.file), 'utf8')),
    );
    if (!parsed.success) {
      return err(appError('INTERNAL', 'The shot analysis is unreadable — analyse it again'));
    }
    const analysis = parsed.data;
    const video = record.info.video;
    const dir = target.dir;
    this.deps.jobs.enqueue({
      kind: 'describe',
      key: `describe:${dir}:${mediaId}`,
      label: `Describing shots · ${record.fileName}`,
      run: async (context) => {
        const tools = await this.deps.tools();
        if (!tools.ok) {
          return tools;
        }
        const described = await describeShots({
          ffmpeg: tools.value.ffmpeg,
          path: record.path,
          clipName: record.fileName,
          video,
          analysis,
          client: this.deps.client,
          signal: context.signal,
          onProgress: (fraction) => {
            context.progress(fraction);
          },
        });
        if (!described.ok) {
          return described;
        }
        const after = this.deps.projects.targetFor(dir);
        if (after === null || getMediaRecord(after.db, mediaId) === undefined) {
          return err(appError('CANCELLED', 'Media or project no longer open'));
        }
        transaction(after.db, () => {
          replaceNotes(
            after.db,
            mediaId,
            'description',
            described.value.flatMap((description) => {
              const shot = analysis.shots[description.shot];
              return shot === undefined
                ? []
                : [{ from: shot.from, to: shot.to, text: description.text }];
            }),
          );
        });
        this.deps.onNotesChanged(mediaId);
        return ok(undefined);
      },
    });
    return ok(null);
  }

  /** Edits a description (empty text removes it). */
  editDescription(id: number, text: string): Result<null> {
    const target = this.deps.projects.currentTarget();
    if (target === null) {
      return err(appError('VALIDATION', 'No project is open'));
    }
    const mediaId = editDescription(target.db, id, text.slice(0, DESCRIPTION_MAX));
    if (mediaId === null) {
      return err(appError('NOT_FOUND', 'That description is gone'));
    }
    this.deps.onNotesChanged(mediaId);
    return ok(null);
  }
}
