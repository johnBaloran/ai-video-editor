import { describe, expect, it } from 'vitest';

import { JobRequestService } from '../../src/main/ai/job-requests';
import { addWords } from '../../src/shared/ai/job-request';
import type { JobMode, JobRequest, PendingJob } from '../../src/shared/ai/job-request';
import { appError } from '../../src/shared/errors';
import { err, ok } from '../../src/shared/result';

const CLIP = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function service(
  mode: JobMode,
  waitMs = 5_000,
): {
  jobs: JobRequestService;
  ran: JobRequest[];
  changes: (readonly PendingJob[])[];
} {
  const ran: JobRequest[] = [];
  const changes: (readonly PendingJob[])[] = [];
  const jobs = new JobRequestService(
    {
      mode: () => mode,
      names: (ids) =>
        ids.every((id) => id === CLIP)
          ? ok(ids.map(() => 'DJI_0001.MP4'))
          : err(appError('NOT_FOUND', 'No media with that id')),
      run: (request) => {
        ran.push(request);
        return Promise.resolve(ok('Started.'));
      },
      onChanged: (list) => {
        changes.push(list);
      },
    },
    waitMs,
  );
  return { jobs, ran, changes };
}

/** The id of the request that's waiting, once it appears. */
async function waiting(jobs: JobRequestService): Promise<string> {
  for (;;) {
    const job = jobs.list().find((candidate) => candidate.status === 'waiting');
    if (job !== undefined) {
      return job.id;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('jobs Claude asks for', () => {
  it('waits for the user; runs only once allowed', async () => {
    const { jobs, ran } = service('ask');
    const asked = jobs.ask({ type: 'transcribe', mediaIds: [CLIP], language: 'taglish' }, 'Speech');
    const id = await waiting(jobs);
    expect(jobs.get(id)).toMatchObject({
      summary: 'Transcribe 1 clip (Taglish) on this Mac',
      detail: 'DJI_0001.MP4',
      why: 'Speech',
    });
    expect(ran).toHaveLength(0);
    expect((await jobs.decide(id, true)).ok).toBe(true);
    const result = await asked;
    expect(result.ok ? result.value : null).toMatchObject({
      status: 'allowed',
      outcome: 'Started.',
    });
    expect(ran).toEqual([{ type: 'transcribe', mediaIds: [CLIP], language: 'taglish' }]);
    expect((await jobs.decide(id, true)).ok).toBe(false); // only once
  });

  it('does nothing when denied', async () => {
    const { jobs, ran } = service('ask');
    const asked = jobs.ask({ type: 'analyseShots', mediaIds: [CLIP] }, '');
    await jobs.decide(await waiting(jobs), false);
    const result = await asked;
    expect(result.ok ? result.value.status : null).toBe('denied');
    expect(ran).toHaveLength(0);
  });

  it('answers "still waiting" after a while, and the user can still allow it later', async () => {
    const { jobs, ran } = service('ask', 20);
    const result = await jobs.ask({ type: 'addVocabulary', words: ['kuya'] }, '');
    const job = result.ok ? result.value : null;
    expect(job?.status).toBe('waiting');
    await jobs.decide(job?.id ?? '', true);
    expect(jobs.get(job?.id ?? '')?.status).toBe('allowed');
    expect(ran).toHaveLength(1);
  });

  it('runs straight away when the user chose that', async () => {
    const { jobs, ran } = service('run');
    const result = await jobs.ask({ type: 'setLanguage', mediaIds: [CLIP], language: 'en' }, '');
    expect(result.ok ? result.value.status : null).toBe('allowed');
    expect(ran).toHaveLength(1);
  });

  it('refuses invalid requests and clips that aren’t in the project, without asking', async () => {
    const { jobs, changes } = service('ask');
    expect((await jobs.ask({ type: 'deleteFootage', mediaIds: [CLIP] }, '')).ok).toBe(false);
    expect((await jobs.ask({ type: 'transcribe', mediaIds: [] }, '')).ok).toBe(false);
    const unknown = await jobs.ask({ type: 'analyseShots', mediaIds: [CLIP, OTHER] }, '');
    expect(unknown.ok ? '' : unknown.error.message).toMatch(/No media/);
    expect(
      (
        await jobs.ask(
          {
            type: 'saveDescriptions',
            mediaId: CLIP,
            descriptions: [{ from: 0, to: 1, text: ' ' }],
          },
          '',
        )
      ).ok,
    ).toBe(false);
    expect(changes).toHaveLength(0);
  });
});

describe('vocabulary', () => {
  it('adds new words once each, within the limit', () => {
    expect(addWords('', ['kuya', 'Jollibee'])).toBe('kuya, Jollibee');
    expect(addWords('kuya, Jollibee', ['Kuya', 'Belém', ' '])).toBe('kuya, Jollibee, Belém');
    expect(addWords('a', ['b, c'])).toBe('a, b c'); // a word can't smuggle in commas
    expect(addWords('x'.repeat(598), ['toolong']).length).toBeLessThanOrEqual(600);
  });
});
