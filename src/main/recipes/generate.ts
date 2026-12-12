/** A sequence from a recipe and (optionally) a song: the generate command the user or assistant applies. */
import { randomUUID } from 'node:crypto';

import type { EditCommandOf } from '../../shared/commands/edit-command';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { mediaFacts } from '../../shared/timeline/media-facts';
import { planSequence } from '../../shared/timeline/recipe-plan';
import type { MusicInput } from '../../shared/timeline/recipe-plan';
import type { MediaService } from '../media/media-service';
import type { ProjectService } from '../project/project-service';

export function generateCommand(
  projects: ProjectService,
  media: MediaService,
  recipeId: string,
  musicMediaId: string | null,
): Result<EditCommandOf<'sequence.generate'>> {
  const stored = projects.recipes().find((candidate) => candidate.id === recipeId);
  const frameRate = projects.snapshot()?.settings.frameRate;
  if (stored === undefined || frameRate === undefined) {
    return err(appError('NOT_FOUND', 'That recipe is no longer in the project'));
  }
  let music: MusicInput | null = null;
  if (musicMediaId !== null) {
    const item = media.library().media.find((candidate) => candidate.id === musicMediaId);
    const facts = item === undefined ? undefined : mediaFacts(item.id, item.info, item.role);
    if (item === undefined || facts === undefined || !facts.hasAudio || facts.reference) {
      return err(appError('VALIDATION', 'Choose music from your own media (with sound)'));
    }
    music = { mediaId: item.id, fileName: item.fileName, facts, rhythm: media.rhythm(item.id) };
  }
  const plan = planSequence({
    recipe: stored.recipe,
    music,
    frameRate,
    createdAt: new Date().toISOString(),
    newId: () => randomUUID(),
  });
  return ok({ type: 'sequence.generate', ...plan });
}
