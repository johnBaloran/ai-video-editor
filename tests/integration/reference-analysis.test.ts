import { musicSections } from '../../src/shared/music-sections';
import { fakeTranscriber } from '../support/fake-whisper';
import { directFrameMeter } from '../../src/main/media/frame-meter';
import { redIsPerson } from '../../src/main/media/red-key-masks';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppStore } from '../../src/main/app-store';
import { JobQueue } from '../../src/main/jobs/job-queue';
import { analyseBeats } from '../../src/main/media/beats';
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
    settings: () => ({ proxyHeight: 540, aiEnabled: false, analyseOnImport: false }),
    onLibraryChanged: () => undefined,
    onImportFinished: () => undefined,
    analyseBeats: (samples) => Promise.resolve(analyseBeats(samples)),
    segmentFrames: redIsPerson,
    frameMeter: directFrameMeter,
    transcriber: () => Promise.resolve(fakeTranscriber()),
    vocabulary: () => '',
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

  it('measures how much each shot moves: still colour shots vs a moving test pattern', () => {
    const shots = media.styleProfile(reel().id)?.shots ?? [];
    const [red, pattern, blue, white] = shots;
    for (const still of [red, blue, white]) {
      expect(still?.motion).toBeLessThan(0.015);
    }
    expect(pattern?.motion).toBeGreaterThan(0.05);
  });

  it('measures the look of part of a clip, matching the analysis of the same frames', async () => {
    // The reel's first shot is solid red (0.8 s); measure just that part.
    const red = unwrap(await media.measureLook(reel().id, 0, 0.6));
    expect(red.colour.r).toBeGreaterThan(0.8);
    expect(red.colour.b).toBeLessThan(0.1);
    const shot = media.styleProfile(reel().id)?.shots[0];
    expect(Math.abs(red.colour.r - (shot?.colour.r ?? 0))).toBeLessThan(0.03);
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

describe('beat tracking (real FFmpeg decode, generated click track)', () => {
  it('measures music automatically: 128 BPM, beats on the clicks', async () => {
    const music = join(temp, 'saved', 'click-128.wav');
    const period = 60 / 128;
    execFileSync(tools.ffmpeg, [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i'],
      `aevalsrc=exprs='0.8*sin(2*PI*1000*t)*exp(-200*mod(t\\,${String(period)}))*lt(mod(t\\,${String(period)})\\,0.03)':s=44100:d=20`,
      music,
    ]);
    unwrap(media.startImport([music]));
    await jobs.whenIdle();
    const item = media.library().media.find((candidate) => candidate.fileName === 'click-128.wav');
    expect(item?.tempo?.bpm).toBeCloseTo(128, 0);
    const rhythm = media.rhythm(item?.id ?? '');
    const errors = (rhythm?.beatsUs ?? [])
      .map((us) => us / 1_000_000)
      .filter((time) => time > 2 && time < 18)
      .map((time) => Math.abs(time - Math.round(time / period) * period));
    expect(errors.length).toBeGreaterThan(25);
    expect(Math.max(...errors)).toBeLessThan(0.025);
  });

  it('measures how loud the music is over time, so its sections can be found', async () => {
    const song = join(temp, 'saved', 'sections.wav');
    const period = 60 / 120;
    execFileSync(tools.ffmpeg, [
      ...['-v', 'error', '-y', '-f', 'lavfi', '-i'],
      // Quiet to 10 s, loud to 25 s, quiet to 32 s, loud to 45 s — with a click on every beat.
      `aevalsrc=exprs='if(lt(t\\,10)\\,0.03\\,if(lt(t\\,25)\\,0.7\\,if(lt(t\\,32)\\,0.03\\,0.7)))*(0.6*sin(2*PI*220*t)+0.4*lt(mod(t\\,${String(period)})\\,0.03))':s=44100:d=45`,
      song,
    ]);
    unwrap(media.startImport([song]));
    await jobs.whenIdle();
    const item = media.library().media.find((candidate) => candidate.fileName === 'sections.wav');
    const rhythm = media.rhythm(item?.id ?? '');
    expect(rhythm?.energyDb?.length).toBeGreaterThanOrEqual(89);
    const sections = musicSections(
      rhythm?.energyDb ?? [],
      (rhythm?.beatsUs ?? []).map((us) => us / 1_000_000),
    );
    expect(sections.map((section) => section.label)).toEqual(['intro', 'drop', 'break', 'drop']);
    expect(Math.abs((sections[1]?.from ?? 0) - 10)).toBeLessThan(1.5);
  }, 60_000);
});
