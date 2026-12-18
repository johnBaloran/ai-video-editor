import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppStore } from '../../src/main/app-store';
import { PROJECT_MIGRATIONS } from '../../src/main/db/migrations';
import { migrate } from '../../src/main/db/migrate';
import { openDatabase } from '../../src/main/db/sqlite';
import { insertMedia } from '../../src/main/media/media-repository';
import { projectDbPath } from '../../src/main/project/project-files';
import { insertProject } from '../../src/main/project/project-repository';
import { ProjectService } from '../../src/main/project/project-service';
import { DEFAULT_PROJECT_SETTINGS } from '../../src/shared/model/project';
import type { MediaRecord } from '../../src/shared/model/media';
import { RecipeSchema } from '../../src/shared/model/recipe';
import { planSequence, WHOLE_SONG } from '../../src/shared/timeline/recipe-plan';
import { toFrames } from '../../src/shared/brand';
import type { SequenceTimeline } from '../../src/shared/model/timeline';
import type { Result } from '../../src/shared/result';
import { NEUTRAL_COLOUR } from '../../src/shared/colour/grade';

const MEDIA_ID = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const fresh = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

/** A 10 s, 30 fps clip with sound. Inserted directly: these tests don't need FFmpeg. */
const RECORD: MediaRecord = {
  id: MEDIA_ID,
  path: '/Volumes/Card/DJI_0001.MP4',
  fileName: 'DJI_0001.MP4',
  sizeBytes: 1000,
  mtimeMs: 0,
  contentHash: 'hash',
  kind: 'video',
  status: 'online',
  info: {
    container: 'mov',
    durationUs: 10_000_000,
    bitRate: null,
    video: {
      codec: 'h264',
      profile: null,
      width: 1920,
      height: 1080,
      rotation: 0,
      frameRate: { num: 30, den: 1 },
      variableFrameRate: false,
      pixelFormat: 'yuv420p',
      bitDepth: 8,
      colorSpace: null,
      colorTransfer: null,
      colorPrimaries: null,
      colorRange: null,
      hdr: false,
    },
    audio: { codec: 'aac', sampleRate: 48_000, channels: 2, channelLayout: null },
  },
  probeJson: '{}',
  recordedAt: null,
  importedAt: '2026-12-09T12:00:00.000Z',
  favourite: false,
  role: 'footage',
  language: 'auto',
  displayName: null,
};

let temp: string;
let store: AppStore;
let service: ProjectService;

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'ave-timeline-'));
  store = AppStore.open(join(temp, 'app.sqlite'));
  service = new ProjectService(store, () => undefined);
});

afterEach(() => {
  service.shutdown();
  store.close();
  rmSync(temp, { recursive: true, force: true });
});

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function only(): SequenceTimeline {
  const [sequence] = service.timeline().sequences;
  if (sequence === undefined) {
    throw new Error('No sequence');
  }
  return sequence;
}

function trackId(name: string): string {
  const found = only().tracks.find((track) => track.name === name);
  if (found === undefined) {
    throw new Error(`No track ${name}`);
  }
  return found.id;
}

async function projectWithMedia(): Promise<string> {
  const dir = join(temp, 'Edit');
  unwrap(await service.create(dir));
  const target = service.currentTarget();
  if (target === null) {
    throw new Error('No project');
  }
  insertMedia(target.db, RECORD);
  return dir;
}

/** Plain objects: the engine validates (and brands) them, as it does for IPC input. */
function addClip(at: number, idFrom: number): Record<string, unknown> {
  return {
    type: 'timeline.addClips',
    sequenceId: only().sequence.id,
    mode: 'overwrite',
    at: at,
    items: [
      {
        mediaId: MEDIA_ID,
        sourceIn: 30,
        sourceOut: 90,
        videoTrackId: trackId('V1'),
        audioTrackId: trackId('A1'),
      },
    ],
    newIds: Array.from({ length: 8 }, (_, i) => fresh(idFrom + i)),
  };
}

describe('timeline in a project', () => {
  it('new projects start with Sequence 1 and tracks V1, V2, A1, A2', async () => {
    unwrap(await service.create(join(temp, 'New')));
    const { sequence, tracks, clips } = only();
    expect(sequence).toMatchObject({ name: 'Sequence 1', frameRate: { num: 30, den: 1 } });
    expect(
      tracks.map((track) => `${track.kind}:${String(track.index)}:${track.name}`).sort(),
    ).toEqual(['audio:0:A1', 'audio:1:A2', 'video:0:V1', 'video:1:V2']);
    expect(clips).toEqual([]);
  });

  it('projects from before the timeline get a sequence when opened', async () => {
    const dir = join(temp, 'Old');
    mkdirSync(dir);
    const db = openDatabase(projectDbPath(dir));
    unwrap(migrate(db, PROJECT_MIGRATIONS.slice(0, 2), 'project'));
    insertProject(db, {
      id: fresh(1),
      name: 'Old',
      createdAt: '2026-01-01T00:00:00.000Z',
      settings: DEFAULT_PROJECT_SETTINGS,
    });
    db.close();
    const snapshot = unwrap(await service.open(dir));
    expect(snapshot.schemaVersion).toBe(PROJECT_MIGRATIONS.length);
    expect(only().tracks).toHaveLength(4);
  });

  it('applies, undoes and redoes timeline edits through the edit engine, across a reopen', async () => {
    const dir = await projectWithMedia();
    unwrap(await service.applyEdit(addClip(0, 100), 'user'));
    const added = only().clips;
    expect(added).toHaveLength(2);
    expect(added.map((clip) => [clip.start, clip.duration, clip.sourceIn])).toEqual([
      [0, 60, 30],
      [0, 60, 30],
    ]);

    const video = added.find((clip) => clip.trackId === trackId('V1'));
    if (video === undefined) {
      throw new Error('no video clip');
    }
    const split = unwrap(
      await service.applyEdit(
        {
          type: 'timeline.split',
          sequenceId: only().sequence.id,
          at: 20,
          clipIds: [video.id],
          newIds: [fresh(200), fresh(201), fresh(202)],
        },
        'user',
      ),
    );
    expect(split.history.undoLabel).toBe('Split');
    const afterSplit = only().clips;
    expect(afterSplit).toHaveLength(4);

    // History survives closing and reopening the project.
    unwrap(await service.close());
    unwrap(await service.open(dir));
    unwrap(await service.undo());
    expect(only().clips).toEqual(added);
    unwrap(await service.undo());
    expect(only().clips).toEqual([]);
    unwrap(await service.redo());
    unwrap(await service.redo());
    expect([...only().clips].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [...afterSplit].sort((a, b) => a.id.localeCompare(b.id)),
    );
  });

  it('stores clip transforms and grades, and undoes them across a reopen', async () => {
    const dir = await projectWithMedia();
    unwrap(await service.applyEdit(addClip(0, 100), 'user'));
    const video = only().clips.find((clip) => clip.trackId === trackId('V1'));
    if (video === undefined) {
      throw new Error('no video clip');
    }
    const result = unwrap(
      await service.applyEdit(
        {
          type: 'clip.transform',
          sequenceId: only().sequence.id,
          clipIds: [video.id],
          transform: { scale: 3.16, x: 0.1, y: 0 },
        },
        'user',
      ),
    );
    expect(result.history.undoLabel).toBe('Transform');
    const graded = unwrap(
      await service.applyEdit(
        {
          type: 'clip.colour',
          sequenceId: only().sequence.id,
          clipIds: [video.id],
          colour: { ...NEUTRAL_COLOUR, temperature: 35, contrast: 10 },
        },
        'user',
      ),
    );
    expect(graded.history.undoLabel).toBe('Colour');
    unwrap(
      await service.applyEdit(
        {
          type: 'clip.speed',
          sequenceId: only().sequence.id,
          clipIds: [video.id],
          speed: { ease: 'smooth', keys: [{ frame: 0, speed: 1.5 }] },
          keepSource: false,
        },
        'user',
      ),
    );
    unwrap(
      await service.applyEdit(
        {
          type: 'clip.opacity',
          sequenceId: only().sequence.id,
          clipIds: [video.id],
          opacity: 0.5,
        },
        'user',
      ),
    );
    unwrap(await service.close());
    unwrap(await service.open(dir));
    const stored = only().clips.find((clip) => clip.id === video.id);
    expect(stored?.transform).toEqual({ scale: 3.16, x: 0.1, y: 0 });
    expect(stored?.colour).toEqual({ ...NEUTRAL_COLOUR, temperature: 35, contrast: 10 });
    expect(stored?.opacity).toBe(0.5);
    expect(stored?.speed).toEqual({ ease: 'smooth', keys: [{ frame: 0, speed: 1.5 }] });
    unwrap(await service.undo());
    expect(only().clips.find((clip) => clip.id === video.id)?.opacity).toBeUndefined();
    unwrap(await service.undo());
    expect(only().clips.find((clip) => clip.id === video.id)?.speed).toBeUndefined();
    unwrap(await service.undo());
    expect(only().clips.find((clip) => clip.id === video.id)?.colour).toBeUndefined();
    unwrap(await service.undo());
    expect(only().clips.find((clip) => clip.id === video.id)).toEqual(video);
  });

  it('stores a transition through the edit engine and undoes it', async () => {
    await projectWithMedia();
    unwrap(await service.applyEdit(addClip(0, 100), 'user'));
    const video = only().clips.find((clip) => clip.trackId === trackId('V1'));
    if (video === undefined) {
      throw new Error('no video clip');
    }
    unwrap(
      await service.applyEdit(
        {
          type: 'timeline.split',
          sequenceId: only().sequence.id,
          at: 20,
          clipIds: [video.id],
          newIds: [fresh(200), fresh(201), fresh(202)],
        },
        'user',
      ),
    );
    const right = only().clips.find((clip) => clip.trackId === trackId('V1') && clip.start === 20);
    const result = unwrap(
      await service.applyEdit(
        {
          type: 'clip.transition',
          sequenceId: only().sequence.id,
          items: [{ clipId: right?.id, transition: { kind: 'dipWhite', duration: 15 } }],
        },
        'user',
      ),
    );
    expect(result.history.undoLabel).toBe('Transition');
    const stored = only().clips.find((clip) => clip.id === right?.id);
    expect(stored?.transition).toEqual({ kind: 'dipWhite', duration: 15 });
    unwrap(await service.undo());
    expect(only().clips.find((clip) => clip.id === right?.id)?.transition).toBeUndefined();
  });

  it('stores text, across a reopen, with undo', async () => {
    const dir = await projectWithMedia();
    const v1 = trackId('V1');
    const item = {
      id: fresh(900),
      sequenceId: only().sequence.id,
      trackId: v1,
      start: 15,
      duration: 45,
      content: 'Into the woods',
      style: {
        font: 'Avenir Next',
        size: 0.07,
        weight: 600,
        italic: false,
        colour: '#ffffff',
        outline: 0.1,
        outlineColour: '#000000',
        box: '#000000',
        boxOpacity: 0.4,
        shadow: false,
        align: 'center',
        x: 0.5,
        y: 0.85,
        maxWidth: 0.9,
        uppercase: true,
      },
      animation: { in: 'typewriter', out: 'fade', frames: 10 },
      corners: null,
    };
    const added = unwrap(
      await service.applyEdit(
        { type: 'text.add', sequenceId: only().sequence.id, items: [item] },
        'user',
      ),
    );
    expect(added.history.undoLabel).toBe('Add Text');
    unwrap(await service.close());
    unwrap(await service.open(dir));
    expect(only().texts.map((text) => [text.content, text.animation.in])).toEqual([
      ['Into the woods', 'typewriter'],
    ]);
    unwrap(await service.undo());
    expect(only().texts).toEqual([]);
  });

  it('rejects invalid edits without recording history', async () => {
    await projectWithMedia();
    unwrap(await service.applyEdit(addClip(0, 100), 'user'));
    const before = service.snapshot()?.history;
    const result = await service.applyEdit(
      {
        type: 'timeline.trim',
        sequenceId: only().sequence.id,
        clipId: only().clips[0]?.id ?? fresh(9),
        edge: 'end',
        delta: 1000,
        ripple: false,
      },
      'user',
    );
    expect(result.ok ? 'ok' : result.error.message).toMatch(/past the end of its media/);
    expect(service.snapshot()?.history).toEqual(before);
  });

  it('locked tracks reject edits; undoing the lock makes them editable again', async () => {
    await projectWithMedia();
    unwrap(await service.applyEdit(addClip(0, 100), 'user'));
    unwrap(
      await service.applyEdit(
        {
          type: 'track.update',
          sequenceId: only().sequence.id,
          trackId: trackId('A1'),
          locked: true,
        },
        'user',
      ),
    );
    const remove = {
      type: 'timeline.delete',
      sequenceId: only().sequence.id,
      clipIds: [only().clips[0]?.id ?? fresh(9)],
      ripple: false,
    };
    const blocked = await service.applyEdit(remove, 'user');
    expect(blocked.ok ? 'ok' : blocked.error.message).toBe('A1 is locked');
    unwrap(await service.undo());
    unwrap(await service.applyEdit(remove, 'user'));
    expect(only().clips).toEqual([]);
  });

  it("media used in the timeline can't be removed from the project", async () => {
    await projectWithMedia();
    unwrap(await service.applyEdit(addClip(0, 100), 'user'));
    const removal = await service.applyEdit({ type: 'media.remove', mediaIds: [MEDIA_ID] }, 'user');
    expect(removal.ok ? 'ok' : removal.error.message).toMatch(/used in the timeline/);
    unwrap(
      await service.applyEdit(
        {
          type: 'timeline.delete',
          sequenceId: only().sequence.id,
          clipIds: [only().clips[0]?.id ?? fresh(9)],
          ripple: false,
        },
        'user',
      ),
    );
    unwrap(await service.applyEdit({ type: 'media.remove', mediaIds: [MEDIA_ID] }, 'user'));
  });
});

describe('sequences', () => {
  const create = (n: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: 'sequence.create',
    sequenceId: fresh(n),
    name: 'Reel',
    frameRate: { num: 30000, den: 1001 },
    width: 1080,
    height: 1920,
    trackIds: [fresh(n + 1), fresh(n + 2), fresh(n + 3), fresh(n + 4)],
    ...extra,
  });
  const reel = (): SequenceTimeline | undefined =>
    service.timeline().sequences.find((s) => s.sequence.id === fresh(500));

  it('creates a 9:16 sequence with V1, V2, A1, A2; undo removes it, redo rebuilds it exactly', async () => {
    await projectWithMedia();
    unwrap(await service.applyEdit(create(500), 'user'));
    const made = reel();
    expect(made?.sequence).toMatchObject({ name: 'Reel', width: 1080, height: 1920 });
    expect(made?.tracks.map((t) => [t.id, t.name])).toEqual([
      [fresh(503), 'A1'],
      [fresh(504), 'A2'],
      [fresh(501), 'V1'],
      [fresh(502), 'V2'],
    ]);
    unwrap(await service.undo());
    expect(reel()).toBeUndefined();
    unwrap(await service.redo());
    expect(reel()?.tracks).toEqual(made?.tracks);
  });

  it('rejects odd sizes, unsupported rates and reused ids', async () => {
    await projectWithMedia();
    const message = async (command: Record<string, unknown>): Promise<string> => {
      const result = await service.applyEdit(command, 'user');
      return result.ok ? 'ok' : result.error.message;
    };
    expect(await message(create(500, { width: 1081 }))).toMatch(/even/);
    expect(await message(create(500, { frameRate: { num: 48, den: 1 } }))).toMatch(
      /supported frame rates/,
    );
    unwrap(await service.applyEdit(create(500), 'user'));
    expect(await message(create(500))).toMatch(/already exists/);
  });

  it('changes settings undoably; the frame rate only while the sequence is empty', async () => {
    await projectWithMedia();
    const id = only().sequence.id;
    unwrap(
      await service.applyEdit(
        {
          type: 'sequence.update',
          sequenceId: id,
          name: 'Main',
          width: 1080,
          height: 1080,
          frameRate: { num: 25, den: 1 },
        },
        'user',
      ),
    );
    expect(only().sequence).toMatchObject({
      name: 'Main',
      width: 1080,
      height: 1080,
      frameRate: { num: 25, den: 1 },
    });
    unwrap(await service.undo());
    expect(only().sequence).toMatchObject({
      name: 'Sequence 1',
      width: 1920,
      height: 1080,
      frameRate: { num: 30, den: 1 },
    });
    unwrap(await service.applyEdit(addClip(0, 100), 'user'));
    const blocked = await service.applyEdit(
      { type: 'sequence.update', sequenceId: id, frameRate: { num: 25, den: 1 } },
      'user',
    );
    expect(blocked.ok ? 'ok' : blocked.error.message).toMatch(
      /only change while the sequence is empty/,
    );
    // Resolution can still change, and a no-op records nothing.
    unwrap(
      await service.applyEdit(
        { type: 'sequence.update', sequenceId: id, width: 1080, height: 1920 },
        'user',
      ),
    );
    const history = service.snapshot()?.history;
    unwrap(
      await service.applyEdit({ type: 'sequence.update', sequenceId: id, width: 1080 }, 'user'),
    );
    expect(service.snapshot()?.history).toEqual(history);
  });

  it('deletes a sequence with its clips; undo restores every record; the last one stays', async () => {
    await projectWithMedia();
    const first = only().sequence.id;
    const last = await service.applyEdit({ type: 'sequence.delete', sequenceId: first }, 'user');
    expect(last.ok ? 'ok' : last.error.message).toMatch(/at least one sequence/);

    unwrap(await service.applyEdit(addClip(0, 100), 'user'));
    unwrap(
      await service.applyEdit(
        {
          type: 'marker.add',
          sequenceId: first,
          markerId: fresh(600),
          start: 10,
          duration: 30,
          note: 'Slot 1',
          colour: 'sky',
        },
        'user',
      ),
    );
    unwrap(await service.applyEdit(create(500), 'user'));
    const before = service.timeline().sequences.find((s) => s.sequence.id === first);
    expect(before?.markers).toHaveLength(1);
    unwrap(await service.applyEdit({ type: 'sequence.delete', sequenceId: first }, 'user'));
    expect(service.timeline().sequences.map((s) => s.sequence.id)).toEqual([fresh(500)]);
    unwrap(await service.undo());
    const restored = service.timeline().sequences.find((s) => s.sequence.id === first);
    expect(restored).toEqual(before);
  });
});

describe('references', () => {
  it('the edit engine refuses to put a reference on a timeline', async () => {
    await projectWithMedia();
    const target = service.currentTarget();
    if (target === null) {
      throw new Error('No project');
    }
    insertMedia(target.db, {
      ...RECORD,
      id: fresh(800),
      path: '/Reels/style.mp4',
      contentHash: 'ref',
      role: 'reference',
    });
    const command = {
      ...addClip(0, 100),
      items: [
        {
          mediaId: fresh(800),
          sourceIn: 0,
          sourceOut: 30,
          videoTrackId: trackId('V1'),
          audioTrackId: trackId('A1'),
        },
      ],
    };
    const result = await service.applyEdit(command, 'user');
    expect(result.ok ? 'ok' : result.error.message).toMatch(/References can't be placed/);
    expect(only().clips).toEqual([]);
  });

  it('migration v5 keeps existing media as footage', () => {
    const db = new DatabaseSync(':memory:');
    unwrap(migrate(db, PROJECT_MIGRATIONS.slice(0, 4), 'project'));
    db.prepare(
      `INSERT INTO media (id, path, file_name, size_bytes, mtime_ms, content_hash, kind, info_json, probe_json, imported_at)
       VALUES (?, '/a.mp4', 'a.mp4', 1, 0, 'h', 'video', '{}', '{}', '2026-01-01T00:00:00.000Z')`,
    ).run(fresh(1));
    unwrap(migrate(db, PROJECT_MIGRATIONS, 'project'));
    expect(db.prepare('SELECT role FROM media').get()).toEqual({ role: 'footage' });
    expect(() => db.prepare("UPDATE media SET role = 'other'").run()).toThrow(/CHECK constraint/);
    db.close();
  });
});

describe('recipes and templates', () => {
  const recipe = {
    version: 1,
    name: 'Woods',
    width: 1080,
    height: 1920,
    sourceBpm: 120,
    slots: [
      { beats: 2, seconds: 1, transition: 'cut', note: 'wide', colour: null },
      { beats: 1, seconds: 0.5, transition: 'cut', note: '', colour: null },
    ],
  };

  it('create, edit, delete — each undoable, delete restores the record exactly', async () => {
    await projectWithMedia();
    unwrap(
      await service.applyEdit({ type: 'recipe.create', recipeId: fresh(900), recipe }, 'user'),
    );
    const [created] = service.recipes();
    expect(created?.recipe.slots).toHaveLength(2);

    const edited = {
      ...recipe,
      name: 'Woods v2',
      slots: [
        ...recipe.slots,
        { beats: 4, seconds: 2, transition: 'cut', note: 'drop', colour: null },
      ],
    };
    unwrap(
      await service.applyEdit(
        { type: 'recipe.update', recipeId: fresh(900), recipe: edited },
        'user',
      ),
    );
    expect(service.recipes()[0]?.recipe.slots).toHaveLength(3);
    unwrap(await service.undo());
    expect(service.recipes()[0]?.recipe.name).toBe('Woods');

    unwrap(await service.applyEdit({ type: 'recipe.delete', recipeId: fresh(900) }, 'user'));
    expect(service.recipes()).toEqual([]);
    unwrap(await service.undo());
    expect(service.recipes()).toEqual([created]);

    const invalid = await service.applyEdit(
      { type: 'recipe.update', recipeId: fresh(900), recipe: { ...recipe, slots: [] } },
      'user',
    );
    expect(invalid.ok).toBe(false);
  });

  it('generating a sequence from a recipe is one edit; undo removes it, redo rebuilds it exactly', async () => {
    await projectWithMedia();
    const plan = planSequence({
      recipe: RecipeSchema.parse(recipe),
      music: {
        mediaId: MEDIA_ID,
        fileName: 'DJI_0001.MP4',
        facts: {
          id: MEDIA_ID,
          hasVideo: true,
          hasAudio: true,
          rate: { num: 30, den: 1 },
          length: toFrames(300),
          reference: false,
        },
        rhythm: {
          version: 1,
          analysedAt: '2026-12-09T12:00:00.000Z',
          bpm: 120,
          beatsUs: [0, 500_000, 1_000_000, 1_500_000],
          confidence: 0.9,
        },
      },
      frameRate: { num: 30, den: 1 },
      timing: WHOLE_SONG,
      size: { width: 1920, height: 1080 },
      createdAt: '2026-12-09T12:00:00.000Z',
      newId: (() => {
        let n = 1000;
        return () => fresh(n++);
      })(),
    });
    const before = service.snapshot()?.history.undoLabel;
    unwrap(await service.applyEdit({ type: 'sequence.generate', ...plan }, 'user'));
    expect(service.snapshot()?.history.undoLabel).toBe('Generate from Recipe');
    const made = service.timeline().sequences.find((s) => s.sequence.id === plan.sequence.id);
    expect(made?.markers.map((m) => [m.start, m.duration])).toEqual([
      [0, 30],
      [30, 15],
    ]);
    expect(made?.clips).toHaveLength(1);
    unwrap(await service.undo());
    expect(service.timeline().sequences.some((s) => s.sequence.id === plan.sequence.id)).toBe(
      false,
    );
    expect(service.snapshot()?.history.undoLabel).toBe(before);
    unwrap(await service.redo());
    expect(service.timeline().sequences.find((s) => s.sequence.id === plan.sequence.id)).toEqual(
      made,
    );
  });

  it('templates live in the app database, shared by every project', async () => {
    const saved = store.saveTemplate(RecipeSchema.parse(recipe));
    unwrap(await service.create(join(temp, 'Another')));
    expect(store.templates().map((t) => t.id)).toEqual([saved.id]);
    store.deleteTemplate(saved.id);
    expect(store.templates()).toEqual([]);
  });
});
