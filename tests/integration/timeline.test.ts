import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
import type { SequenceTimeline } from '../../src/shared/model/timeline';
import type { Result } from '../../src/shared/result';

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
