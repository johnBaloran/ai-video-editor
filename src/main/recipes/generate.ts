/**
 * A sequence from a recipe and (optionally) a song: the generate command the user or assistant
 * applies. It takes the footage's frame rate and shape.
 */
import { randomUUID } from 'node:crypto';

import type { EditCommandOf } from '../../shared/commands/edit-command';
import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { footageRate, footageSize } from '../../shared/footage-rate';
import { outputSize } from '../../shared/model/recipe';
import { FRAME_RATES } from '../../shared/time';
import { mediaFacts } from '../../shared/timeline/media-facts';
import { planSequence, WHOLE_SONG } from '../../shared/timeline/recipe-plan';
import type { MusicInput, MusicTiming } from '../../shared/timeline/recipe-plan';
import type { MediaService } from '../media/media-service';
import type { ProjectService } from '../project/project-service';

export function generateCommand(
  projects: ProjectService,
  media: MediaService,
  recipeId: string,
  musicMediaId: string | null,
  timing: MusicTiming = WHOLE_SONG,
): Result<EditCommandOf<'sequence.generate'>> {
  const stored = projects.recipes().find((candidate) => candidate.id === recipeId);
  const settings = projects.snapshot()?.settings;
  if (stored === undefined || settings === undefined) {
    return err(appError('NOT_FOUND', 'That recipe is no longer in the project'));
  }
  // The footage decides the rate and (unless the recipe asks for the reference's) the shape.
  const library = media.library().media;
  const rate = footageRate(library);
  const frameRate = rate === null ? settings.frameRate : FRAME_RATES[rate.label];
  const shot = footageSize(library) ?? settings;
  const size =
    stored.recipe.shape === 'reference'
      ? { width: stored.recipe.width, height: stored.recipe.height }
      : outputSize(shot.width, shot.height);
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
    timing,
    frameRate,
    size,
    createdAt: new Date().toISOString(),
    newId: () => randomUUID(),
  });
  return ok({ type: 'sequence.generate', ...plan });
}
