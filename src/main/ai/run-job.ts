/** Doing a job Claude Code asked for, once allowed (see job-requests). */
import type { JobRequest } from '../../shared/ai/job-request';
import { addWords } from '../../shared/ai/job-request';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { microsToFrames } from '../../shared/time';
import { transaction } from '../db/sqlite';
import type { MediaService } from '../media/media-service';
import { getMediaRecord } from '../media/media-repository';
import type { ProjectService } from '../project/project-service';
import { saveDescriptions } from '../search/footage-notes';

export interface RunJobDeps {
  readonly projects: ProjectService;
  readonly media: MediaService;
  readonly vocabulary: () => string;
  readonly setVocabulary: (text: string) => void;
  readonly onNotesChanged: (mediaId: string) => void;
}

const clips = (n: number): string => `${String(n)} clip${n === 1 ? '' : 's'}`;

export async function runJob(deps: RunJobDeps, request: JobRequest): Promise<Result<string>> {
  switch (request.type) {
    case 'setLanguage':
    case 'transcribe': {
      if (request.language !== undefined) {
        const language = request.language;
        const set = await deps.projects.applyEdit(
          {
            type: 'media.setLanguage',
            changes: request.mediaIds.map((mediaId) => ({ mediaId, language })),
          },
          'ai',
        );
        if (!set.ok) {
          return set;
        }
      }
      if (request.type === 'setLanguage') {
        return ok(`Set ${clips(request.mediaIds.length)}’ language (the user can undo it).`);
      }
      const started = deps.media.transcribe(request.mediaIds);
      return started.ok
        ? ok(
            `Transcribing ${clips(request.mediaIds.length)} in the background on the user’s Mac (roughly a minute per minute of speech). get_media_details shows each transcript when it’s ready.`,
          )
        : started;
    }
    case 'analyseShots': {
      const started = deps.media.analyseShots(request.mediaIds);
      return started.ok
        ? ok(
            `Analysing ${clips(request.mediaIds.length)} in the background. get_media_details shows the shots when ready.`,
          )
        : started;
    }
    case 'addVocabulary': {
      const before = deps.vocabulary();
      const after = addWords(before, request.words);
      deps.setVocabulary(after);
      return ok(
        after === before
          ? 'Those words were already there (or the list is full).'
          : `The vocabulary is now: ${after}`,
      );
    }
    case 'saveDescriptions': {
      const target = deps.projects.currentTarget();
      const record = target === null ? undefined : getMediaRecord(target.db, request.mediaId);
      const video = record?.info.video ?? null;
      if (target === null || record === undefined || video === null) {
        return err(appError('NOT_FOUND', 'That clip isn’t in the project, or has no picture'));
      }
      const length = microsToFrames(record.info.durationUs, video.frameRate, 'floor');
      const outside = request.descriptions.find(
        (description) => description.to < description.from || description.to > length,
      );
      if (outside !== undefined) {
        return err(
          appError(
            'VALIDATION',
            `Frames ${String(outside.from)}–${String(outside.to)} aren’t inside the clip (0–${String(length)})`,
          ),
        );
      }
      transaction(target.db, () => {
        saveDescriptions(target.db, request.mediaId, request.descriptions);
      });
      deps.onNotesChanged(request.mediaId);
      return ok(
        `Saved ${String(request.descriptions.length)} description(s) — searchable now, and shown in get_media_details.`,
      );
    }
  }
}
