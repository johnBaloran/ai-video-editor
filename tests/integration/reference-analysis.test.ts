import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppStore } from '../../src/main/app-store';
import { JobQueue } from '../../src/main/jobs/job-queue';
import { MediaService } from '../../src/main/media/media-service';
import type { MediaTools } from '../../src/main/media/media-service';
import { ProjectService } from '../../src/main/project/project-service';
import type { MediaItem } from '../../src/shared/model/media';
import { ok } from '../../src/shared/result';
import type { Result } from '../../src/shared/result';
import { makeReferenceReel, REFERENCE_REEL, requireTools } from '../support/media-fixtures';

let temp: string;
let tools: MediaTools;
let store: AppStore;
let jobs: JobQueue;
let projects: ProjectService;
let media: MediaService;
let projectDir: string;
let reelPath: string;

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function reel(): MediaItem {
  const found = media.library().media.find((item) => item.fileName === 'reel.mp4');
  if (found === undefined) {
    throw new Error('reel not imported');
  }
  return found;
}

beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), 'ave-reference-'));
  tools = await requireTools();
  mkdirSync(join(temp, 'saved'));
  reelPath = join(temp, 'saved', 'reel.mp4');
  makeReferenceReel(tools, reelPath);
  store = AppStore.open(join(temp, 'app.sqlite'));
  jobs = new JobQueue(() => undefined);
  let service: MediaService | null = null;
  projects = new ProjectService(store, () => {
    void service?.onProjectChanged();
  });
  media = new MediaService({
    projects,
    jobs,
    tools: () => Promise.resolve(ok(tools)),
    settings: () => ({ proxyHeight: 540 }),
    onLibraryChanged: () => undefined,
    onImportFinished: () => undefined,
  });
  service = media;
  projectDir = join(temp, 'Styles');
  unwrap(await projects.create(projectDir));
  unwrap(media.startImport([reelPath], 'reference'));
  await jobs.whenIdle();
}, 120_000);

afterAll(() => {
  jobs.cancelAll();
  projects.shutdown();
  store.close();
  rmSync(temp, { recursive: true, force: true });
});

describe('reference analysis (real FFmpeg, generated reel)', () => {
  it('imports as a read-only reference and analyses automatically', () => {
    expect(reel().role).toBe('reference');
    expect(reel().derived.analysis?.status).toBe('ready');
    expect(existsSync(join(projectDir, 'cache', 'analysis', `${reel().id}.jpg`))).toBe(true);
  });

  it('finds every cut within one frame', () => {
    const profile = media.styleProfile(reel().id);
    expect(profile?.durationFrames).toBe(REFERENCE_REEL.frames);
    const found = profile?.shots.slice(1).map((shot) => shot.start) ?? [];
    expect(found).toHaveLength(REFERENCE_REEL.cuts.length);
    found.forEach((frame, index) => {
      expect(Math.abs(frame - (REFERENCE_REEL.cuts[index] ?? -99))).toBeLessThanOrEqual(1);
    });
    expect(profile?.pacing.shotCount).toBe(4);
  });

  it('measures each shot’s look', () => {
    const shots = media.styleProfile(reel().id)?.shots ?? [];
    const [red, , blue, white] = shots;
    expect(red?.colour.r).toBeGreaterThan(0.8);
    expect(red?.colour.g).toBeLessThan(0.25);
    expect(blue?.colour.b).toBeGreaterThan(0.8);
    expect(white?.brightness).toBeGreaterThan(0.95);
    expect(white?.brightness).toBeGreaterThan(red?.brightness ?? 1);
  });

  it('finds the silence and measures loudness', () => {
    const audio = media.styleProfile(reel().id)?.audio;
    expect(audio?.silences).toHaveLength(1);
    const silence = audio?.silences[0];
    expect(
      Math.abs((silence?.start ?? 0) - REFERENCE_REEL.silence.startSeconds * 25),
    ).toBeLessThanOrEqual(3);
    expect(
      Math.abs((silence?.end ?? 0) - REFERENCE_REEL.silence.endSeconds * 25),
    ).toBeLessThanOrEqual(3);
    expect(audio?.loudnessLufs).toBeGreaterThan(-40);
    expect(audio?.loudnessLufs).toBeLessThan(0);
    expect(audio?.audibleRatio).toBeCloseTo(0.75, 1);
  });

  it('footage isn’t analysed (only references are)', async () => {
    const footage = join(temp, 'saved', 'footage.mp4');
    execFileSync(tools.ffmpeg, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=320x180:r=25:d=1',
      '-pix_fmt',
      'yuv420p',
      footage,
    ]);
    unwrap(media.startImport([footage]));
    await jobs.whenIdle();
    const item = media.library().media.find((candidate) => candidate.fileName === 'footage.mp4');
    expect(item?.role).toBe('footage');
    expect(item?.derived.analysis).toBeUndefined();
  });
});
