import { runJob } from '../../src/main/ai/run-job';
import { sentences } from '../../src/shared/transcript';
import type { Transcript } from '../../src/shared/transcript';
import { z } from 'zod';
import { TranscriptSchema } from '../../src/shared/transcript';
import { fakeTranscriber } from '../support/fake-whisper';
import { searchNotes } from '../../src/main/search/footage-notes';
import { directFrameMeter } from '../../src/main/media/frame-meter';
import { redIsPerson } from '../../src/main/media/red-key-masks';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppStore } from '../../src/main/app-store';
import { JobQueue } from '../../src/main/jobs/job-queue';
import { analyseBeats } from '../../src/main/media/beats';
import { MediaService } from '../../src/main/media/media-service';
import type { MediaTools } from '../../src/main/media/media-service';
import { ProjectService } from '../../src/main/project/project-service';
import type { ImportReport } from '../../src/shared/jobs';
import type { MediaItem } from '../../src/shared/model/media';
import type { Result } from '../../src/shared/result';
import { ok } from '../../src/shared/result';
import { makeFixtures, requireTools } from '../support/media-fixtures';
import type { Fixtures } from '../support/media-fixtures';

let temp: string;
let tools: MediaTools;
let fixtures: Fixtures;
let store: AppStore;
let jobs: JobQueue;
let projects: ProjectService;
let media: MediaService;
let projectDir: string;
const reports: ImportReport[] = [];
const sourceHashes = new Map<string, string>();
/** Every file in the footage folder before the tests: nothing may be added, moved or removed. */
let footageListing: string[] = [];

function listTree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
}

function sha(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function item(fileName: string): MediaItem {
  const found = media.library().media.find((candidate) => candidate.fileName === fileName);
  if (found === undefined) {
    throw new Error(`${fileName} not in library`);
  }
  return found;
}

/** The 640×360 clip — imported under either of its two identical names (whichever won). */
function cardClip(): MediaItem {
  const found = media.library().media.find((candidate) => candidate.fileName.includes('0001'));
  if (found === undefined) {
    throw new Error('DJI_0001 clip not in library');
  }
  return found;
}

async function settle(): Promise<void> {
  await jobs.whenIdle();
}

beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), 'ave-media-'));
  tools = await requireTools();
  fixtures = makeFixtures(tools, join(temp, 'card'));
  for (const path of [
    fixtures.h264,
    fixtures.h264Copy,
    fixtures.hevcRotated,
    fixtures.wav,
    fixtures.nested,
  ]) {
    sourceHashes.set(path, sha(path));
  }
  footageListing = listTree(join(temp, 'card'));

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
    onImportFinished: (report) => reports.push(report),
    analyseBeats: (samples) => Promise.resolve(analyseBeats(samples)),
    segmentFrames: redIsPerson,
    frameMeter: directFrameMeter,
    transcriber: () => Promise.resolve(fakeTranscriber()),
    vocabulary: () => '',
  });
  service = media;
  projectDir = join(temp, 'Lisbon');
  unwrap(await projects.create(projectDir));
}, 60_000);

afterAll(() => {
  jobs.cancelAll();
  projects.shutdown();
  store.close();
  rmSync(temp, { recursive: true, force: true });
});

describe('import', () => {
  it('imports a folder recursively, skipping duplicates and unsupported files', async () => {
    unwrap(media.startImport([fixtures.root]));
    await settle();

    const report = reports.at(-1);
    expect(report?.imported).toBe(4);
    expect(report?.duplicates).toHaveLength(1);
    expect(report?.unsupported).toEqual([fixtures.text]);
    expect(report?.failed).toEqual([]);
    expect(media.library().media).toHaveLength(4);
  }, 60_000);

  it('reads real metadata for each file', () => {
    const fromCard = cardClip();
    expect(fromCard.info.video).toMatchObject({
      codec: 'h264',
      width: 640,
      height: 360,
      frameRate: { num: 30000, den: 1001 },
    });
    expect(fromCard.info.audio).toMatchObject({ codec: 'aac', sampleRate: 48000 });
    expect(fromCard.recordedAt).toBe('2026-06-01T18:30:00.000Z');

    expect(item('DJI_0002.MP4').info.video).toMatchObject({
      codec: 'hevc',
      bitDepth: 10,
      rotation: 90,
    });
    expect(item('ambience.wav')).toMatchObject({ kind: 'audio', info: { video: null } });
    expect(item('DJI_0003.MP4')).toMatchObject({
      folder: join(fixtures.root, 'day2'),
      info: { audio: null, video: { frameRate: { num: 25, den: 1 } } },
    });
  });

  it('generates thumbnails, filmstrips and waveforms in the project cache', () => {
    const clip = item('DJI_0003.MP4');
    expect(clip.derived.thumbnail?.status).toBe('ready');
    expect(clip.derived.filmstrip?.status).toBe('ready');
    expect(clip.derived.waveform).toBeUndefined(); // no audio stream

    const wav = item('ambience.wav');
    expect(wav.derived.waveform?.status).toBe('ready');
    const peaks = readFileSync(join(projectDir, `cache/waveforms/${wav.id}.bin`));
    expect(peaks.length).toBeGreaterThanOrEqual(199); // 2 s at 100 peaks/s
    // FFmpeg's sine source is 1/8 full scale: 0.125 × 255 ≈ 32
    expect(Math.max(...peaks)).toBeGreaterThanOrEqual(31);
    expect(Math.max(...peaks)).toBeLessThanOrEqual(33);

    const thumb = media.resolveAsset('thumbnail', clip.id);
    expect(thumb?.contentType).toBe('image/jpeg');
    expect(thumb === null ? false : existsSync(thumb.path)).toBe(true);
    expect(
      readdirSync(join(projectDir, 'cache/thumbnails')).some((f) => f.includes('.partial')),
    ).toBe(false);
  });

  it('treats a re-import of the same folder as all duplicates', async () => {
    unwrap(media.startImport([fixtures.root]));
    await settle();
    expect(reports.at(-1)).toMatchObject({ imported: 0 });
    expect(reports.at(-1)?.duplicates).toHaveLength(5);
  }, 60_000);

  it('serves sources by id only, and never files outside the library', () => {
    const clip = item('DJI_0003.MP4');
    expect(media.resolveAsset('source', clip.id)?.path).toBe(fixtures.nested);
    expect(media.resolveAsset('source', '00000000-0000-4000-8000-000000000000')).toBeNull();
    expect(media.resolveAsset('proxy', clip.id)).toBeNull(); // no proxy yet
  });
});

describe('organising (undoable edits)', () => {
  it('favourites, tags and collections, with undo', async () => {
    const clip = item('DJI_0003.MP4');
    unwrap(
      await projects.applyEdit(
        { type: 'media.setFavourite', changes: [{ mediaId: clip.id, favourite: true }] },
        'user',
      ),
    );
    unwrap(
      await projects.applyEdit(
        {
          type: 'media.setTags',
          changes: [{ mediaId: clip.id, tags: ['sunset', ' Sunset ', 'beach'] }],
        },
        'user',
      ),
    );
    const collectionId = '22222222-2222-4222-8222-222222222222';
    unwrap(
      await projects.applyEdit(
        { type: 'collection.create', collectionId, name: 'Opening', mediaIds: [clip.id] },
        'user',
      ),
    );

    expect(item('DJI_0003.MP4')).toMatchObject({ favourite: true, tags: ['beach', 'sunset'] });
    expect(media.library().collections).toEqual([
      { id: collectionId, name: 'Opening', mediaIds: [clip.id] },
    ]);

    const duplicate = await projects.applyEdit(
      {
        type: 'collection.create',
        collectionId: '33333333-3333-4333-8333-333333333333',
        name: 'opening',
        mediaIds: [],
      },
      'user',
    );
    expect(duplicate.ok).toBe(false);

    unwrap(await projects.undo()); // collection
    unwrap(await projects.undo()); // tags
    expect(media.library().collections).toEqual([]);
    expect(item('DJI_0003.MP4')).toMatchObject({ favourite: true, tags: [] });
    unwrap(await projects.redo());
    expect(item('DJI_0003.MP4').tags).toEqual(['beach', 'sunset']);
  });

  it('removes media without touching files, and undo restores it exactly', async () => {
    const clip = item('DJI_0003.MP4');
    unwrap(await projects.applyEdit({ type: 'media.remove', mediaIds: [clip.id] }, 'user'));
    expect(media.library().media.some((m) => m.id === clip.id)).toBe(false);
    expect(existsSync(fixtures.nested)).toBe(true);

    unwrap(await projects.undo());
    const restored = item('DJI_0003.MP4');
    expect(restored.id).toBe(clip.id);
    expect(restored.tags).toEqual(['beach', 'sunset']);
    expect(restored.derived.thumbnail?.status).toBe('ready'); // cache survived
  });
});

describe('missing media and relinking', () => {
  it('detects moved files, refuses the wrong file, and relinks siblings together', async () => {
    const moved = join(temp, 'moved');
    mkdirSync(moved);
    const wavTarget = join(moved, 'ambience.wav');
    const nestedTarget = join(moved, 'DJI_0003.MP4');
    renameSync(fixtures.wav, wavTarget);
    renameSync(fixtures.nested, nestedTarget);

    const library = await media.checkMissing();
    expect(
      library.media
        .filter((m) => m.status === 'missing')
        .map((m) => m.fileName)
        .sort(),
    ).toEqual(['DJI_0003.MP4', 'ambience.wav']);
    expect(media.resolveAsset('source', item('ambience.wav').id)).toBeNull();

    const wrong = await media.relink(item('ambience.wav').id, nestedTarget);
    expect(wrong.ok).toBe(false);

    expect(unwrap(await media.relink(item('ambience.wav').id, wavTarget))).toBe(2);
    expect(item('ambience.wav')).toMatchObject({ status: 'online', path: wavTarget });
    expect(item('DJI_0003.MP4')).toMatchObject({ status: 'online', path: nestedTarget });

    // put them back for the source-integrity check
    renameSync(wavTarget, fixtures.wav);
    renameSync(nestedTarget, fixtures.nested);
    await media.checkMissing();
    unwrap(await media.relink(item('ambience.wav').id, fixtures.wav));
    unwrap(await media.relink(item('DJI_0003.MP4').id, fixtures.nested));
    expect(media.library().media.every((m) => m.status === 'online')).toBe(true);
  }, 60_000);
});

describe('proxies', () => {
  it('creates an upright H.264 proxy at the configured height', async () => {
    const clip = item('DJI_0002.MP4'); // 320×180 rotated 90° → displays 180×320
    unwrap(media.createProxies([clip.id]));
    await settle();
    expect(item('DJI_0002.MP4').derived.proxy?.status).toBe('ready');

    const proxy = media.resolveAsset('proxy', clip.id);
    expect(proxy).not.toBeNull();
    const probe = execFileSync(tools.ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height',
      '-of',
      'csv=p=0',
      proxy?.path ?? '',
    ])
      .toString()
      .trim();
    const [codec, width, height] = probe.split(',');
    expect(codec).toBe('h264');
    expect(Number(height)).toBe(320); // never upscaled beyond the source
    expect(Number(width)).toBeLessThan(Number(height)); // rotation applied
  }, 60_000);

  it('cleans up when a job is cancelled', async () => {
    const clip = cardClip();
    unwrap(media.createProxies([clip.id]));
    jobs.cancelAll();
    await settle();
    expect(
      readdirSync(join(projectDir, 'cache/proxies')).filter((f) => f.includes('.partial')),
    ).toEqual([]);
    expect(cardClip().derived.proxy?.status).not.toBe('ready');
  }, 60_000);
});

describe('footage analysis and search', () => {
  it('analyses a clip, indexes its shots, and finds moments by everyday words', async () => {
    const clip = cardClip();
    unwrap(media.analyseShots([clip.id]));
    await settle();
    expect(cardClip().derived.shots?.status).toBe('ready');
    expect(media.resolveAsset('shots', clip.id)?.contentType).toBe('application/json');
    expect(media.resolveAsset('shotsheet', clip.id)?.contentType).toBe('image/jpeg');
    const db = projects.currentTarget()?.db;
    if (db === undefined) {
      throw new Error('no project');
    }
    // A test pattern on a tripod: one still, steady, sharp shot.
    const hits = searchNotes(db, 'steady still shots');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((hit) => hit.mediaId === clip.id && hit.source === 'shots')).toBe(true);
    expect(searchNotes(db, 'shaky')).toEqual([]);
    // Word endings are stemmed: a plural finds the singular.
    expect(searchNotes(db, 'tripods').length).toBeGreaterThan(0);
    // Analysing again replaces the notes instead of adding more.
    unwrap(media.analyseShots([clip.id]));
    await settle();
    expect(cardClip().derived.shots?.status).toBe('ready'); // the old sheet is replaced
    expect(searchNotes(db, 'steady still')).toHaveLength(hits.length);
  }, 60_000);
});

describe('transcription', () => {
  it('transcribes speech word by word, keeps it with the project, and makes it searchable', async () => {
    const sound = item('ambience.wav');
    unwrap(media.transcribe([sound.id]));
    await settle();
    expect(item('ambience.wav').derived.transcript?.status).toBe('ready');
    const file = media.resolveAsset('transcript', sound.id);
    expect(file?.path).toContain(`${projectDir}/transcripts/`);
    const transcript = TranscriptSchema.parse(JSON.parse(readFileSync(file?.path ?? '', 'utf8')));
    expect(transcript.language).toBe('en');
    expect(transcript.words.map((word) => word.text)).toEqual([
      'Hello',
      'and',
      'welcome',
      'back.',
      'Um,',
      'today',
      'we',
      'make',
      'coffee.',
    ]);
    const db = projects.currentTarget()?.db;
    if (db === undefined) {
      throw new Error('no project');
    }
    const hits = searchNotes(db, 'welcome back');
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ mediaId: sound.id, source: 'transcript' });
    expect(searchNotes(db, 'coffee')[0]?.text).toBe('Um, today we make coffee.');
    // Nothing is left in the scratch folder.
    expect(existsSync(join(projectDir, 'cache', 'transcribe', sound.id))).toBe(false);
  }, 60_000);
});

describe('display names', () => {
  it('names an item in the app (undoable); the file keeps its name', async () => {
    const clip = cardClip();
    unwrap(
      await projects.applyEdit(
        { type: 'media.rename', mediaId: clip.id, name: ' Beach walk ' },
        'user',
      ),
    );
    expect(cardClip().displayName).toBe('Beach walk');
    expect(cardClip().fileName).toBe(clip.fileName);
    expect(existsSync(clip.path)).toBe(true);
    unwrap(await projects.undo());
    expect(cardClip().displayName).toBeNull();
    const empty = await projects.applyEdit(
      { type: 'media.rename', mediaId: clip.id, name: '   ' },
      'user',
    );
    expect(empty.ok).toBe(false);
  });
});

describe('transcription language', () => {
  it('is set per clip (several at once, undoable) and sent to Whisper with the vocabulary', async () => {
    const sound = item('ambience.wav');
    const clip = cardClip();
    unwrap(
      await projects.applyEdit(
        {
          type: 'media.setLanguage',
          changes: [
            { mediaId: sound.id, language: 'taglish' },
            { mediaId: clip.id, language: 'taglish' },
          ],
        },
        'user',
      ),
    );
    expect(item('ambience.wav').language).toBe('taglish');
    expect(cardClip().language).toBe('taglish');
    unwrap(await projects.undo());
    expect(item('ambience.wav').language).toBe('auto');
    unwrap(await projects.redo());

    const argsFile = join(temp, 'whisper-args.json');
    process.env['FAKE_WHISPER_ARGS'] = argsFile;
    try {
      unwrap(media.transcribe([sound.id]));
      await settle();
    } finally {
      delete process.env['FAKE_WHISPER_ARGS'];
    }
    const args = z.array(z.string()).parse(JSON.parse(readFileSync(argsFile, 'utf8')));
    expect(args[args.indexOf('-l') + 1]).toBe('tl');
    expect(args[args.indexOf('--prompt') + 1]).toMatch(/Taglish/);
    const file = media.resolveAsset('transcript', sound.id);
    const transcript = TranscriptSchema.parse(JSON.parse(readFileSync(file?.path ?? '', 'utf8')));
    expect(transcript.setting).toBe('taglish');
  }, 60_000);
});

describe('transcript fixes', () => {
  it('Claude’s fixes keep Whisper’s words and never touch sentences the user corrected', async () => {
    const sound = item('ambience.wav');
    unwrap(media.transcribe([sound.id]));
    await settle();
    const read = (): Transcript => unwrap(media.transcript(sound.id)).transcript;
    const before = read();
    const first = sentences(before.words)[0];
    if (first === undefined) {
      throw new Error('no speech');
    }
    unwrap(
      media.correctTranscript(sound.id, first.start, first.count, 'Hello and welcome back, kuya.'),
    );
    const refused = media.correctTranscript(
      sound.id,
      first.start,
      4,
      'anything',
      'ai',
      read()
        .words.slice(first.start, first.start + 4)
        .map((word) => word.text)
        .join(' '),
    );
    expect(refused.ok ? '' : refused.error.message).toMatch(/by hand/);
    const second = sentences(read().words)[1];
    if (second === undefined) {
      throw new Error('one sentence only');
    }
    expect(
      media.correctTranscript(sound.id, second.start, second.count, 'x', 'ai', 'not what it says')
        .ok,
    ).toBe(false);
    unwrap(
      media.correctTranscript(
        sound.id,
        second.start,
        second.count,
        'Um, ngayon gagawa tayo ng kape.',
        'ai',
        second.text,
      ),
    );
    expect(read().original).toEqual(before.words);
    expect(read().words.some((word) => word.edited === 'ai')).toBe(true);
    unwrap(media.restoreWhisperText(sound.id, first.start, first.count + 1));
    expect(read().words.slice(0, first.count)).toEqual(before.words.slice(0, first.count));
  }, 60_000);
});

describe('noise reduction', () => {
  it('makes a cleaned copy of the sound only, and never for media without sound', async () => {
    const sound = item('ambience.wav');
    unwrap(media.createDenoised([sound.id]));
    await settle();
    expect(item('ambience.wav').derived.denoised?.status).toBe('ready');
    const copy = media.resolveAsset('denoised', sound.id);
    expect(copy?.contentType).toBe('audio/mp4');
    const streams = execFileSync(tools.ffprobe, [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name',
      '-of',
      'csv=p=0',
      copy?.path ?? '',
    ])
      .toString()
      .trim();
    expect(streams).toBe('aac,audio');
    // Asking again while it's ready queues nothing; picture-only media gets nothing.
    unwrap(media.createDenoised([sound.id]));
    const picture = item('DJI_0002.MP4');
    unwrap(media.createDenoised([picture.id]));
    await settle();
    expect(item('DJI_0002.MP4').derived.denoised).toBeUndefined();
  }, 60_000);
});

describe('jobs Claude asks for', () => {
  it('sets language and transcribes, analyses, adds vocabulary, and saves checked descriptions', async () => {
    const clip = cardClip();
    let vocabulary = 'kuya';
    const notes: string[] = [];
    const deps = {
      projects,
      media,
      vocabulary: () => vocabulary,
      setVocabulary: (text: string) => {
        vocabulary = text;
      },
      onNotesChanged: (mediaId: string) => {
        notes.push(mediaId);
      },
    };
    const sound = item('ambience.wav');
    unwrap(await runJob(deps, { type: 'transcribe', mediaIds: [sound.id], language: 'en' }));
    unwrap(await runJob(deps, { type: 'analyseShots', mediaIds: [clip.id] }));
    await settle();
    expect(item('ambience.wav').language).toBe('en');
    expect(item('ambience.wav').derived.transcript?.status).toBe('ready');
    expect(cardClip().derived.shots?.status).toBe('ready');
    unwrap(await runJob(deps, { type: 'addVocabulary', words: ['Belém', 'KUYA'] }));
    expect(vocabulary).toBe('kuya, Belém');

    const outside = await runJob(deps, {
      type: 'saveDescriptions',
      mediaId: clip.id,
      descriptions: [{ from: 0, to: 100_000, text: 'Too long' }],
    });
    expect(outside.ok).toBe(false);
    unwrap(
      await runJob(deps, {
        type: 'saveDescriptions',
        mediaId: clip.id,
        descriptions: [{ from: 0, to: 10, text: 'Red and white test card on a tripod' }],
      }),
    );
    unwrap(
      await runJob(deps, {
        type: 'saveDescriptions',
        mediaId: clip.id,
        descriptions: [{ from: 0, to: 10, text: 'A colour test card, held still' }], // same shot: replaced
      }),
    );
    expect(notes).toEqual([clip.id, clip.id]);
    const db = projects.currentTarget()?.db;
    if (db === undefined) {
      throw new Error('no project');
    }
    const found = searchNotes(db, 'colour test card');
    expect(found.some((hit) => hit.text === 'A colour test card, held still')).toBe(true);
    // The replaced description is gone (shot tags may still say "tripod").
    expect(searchNotes(db, 'tripod').filter((hit) => hit.source === 'description')).toEqual([]);
  }, 60_000);
});

describe('safety', () => {
  it('never modified any source file', () => {
    for (const [path, hash] of sourceHashes) {
      expect(sha(path), path).toBe(hash);
      expect(statSync(path).isFile()).toBe(true);
    }
  });

  it('never wrote, moved or removed anything in the footage folder', () => {
    expect(listTree(join(temp, 'card'))).toEqual(footageListing);
  });
});
