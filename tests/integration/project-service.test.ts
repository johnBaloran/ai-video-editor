import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppStore } from '../../src/main/app-store';
import { PROJECT_SUBDIRS } from '../../src/main/project/project-files';
import { backupProject, ProjectService } from '../../src/main/project/project-service';
import type { ProjectSnapshot } from '../../src/shared/model/project';
import type { Result } from '../../src/shared/result';

let temp: string;
let store: AppStore;
let service: ProjectService;
let published: (ProjectSnapshot | null)[];

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'ave-project-'));
  store = AppStore.open(join(temp, 'app.sqlite'));
  published = [];
  service = new ProjectService(store, (snapshot) => {
    published.push(snapshot);
  });
});

afterEach(() => {
  service.shutdown();
  store.close();
  rmSync(temp, { recursive: true, force: true });
});

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`Expected ok, got ${result.error.code}: ${result.error.message}`);
  }
  return result.value;
}

function errorCode<T>(result: Result<T>): string {
  return result.ok ? 'ok' : result.error.code;
}

describe('create', () => {
  it('creates the folder layout, database and recents entry', async () => {
    const dir = join(temp, 'Lisbon Trip');
    const snapshot = unwrap(await service.create(dir));

    expect(snapshot.name).toBe('Lisbon Trip');
    expect(snapshot.path).toBe(dir);
    expect(snapshot.settings.frameRate).toEqual({ num: 30, den: 1 });
    expect(snapshot.history).toEqual({
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      redoLabel: null,
    });
    expect(existsSync(join(dir, 'project.sqlite'))).toBe(true);
    for (const sub of PROJECT_SUBDIRS) {
      expect(existsSync(join(dir, sub)), sub).toBe(true);
    }
    expect(store.listRecents()[0]).toMatchObject({
      path: dir,
      name: 'Lisbon Trip',
      available: true,
    });
    expect(published.at(-1)).toEqual(snapshot);
  });

  it('refuses a non-empty folder and leaves it untouched', async () => {
    const dir = join(temp, 'footage');
    mkdirSync(dir);
    writeFileSync(join(dir, 'clip.mp4'), 'not really a video');

    expect(errorCode(await service.create(dir))).toBe('VALIDATION');
    expect(readdirSync(dir)).toEqual(['clip.mp4']);
    expect(service.snapshot()).toBeNull();
  });
});

describe('open / close / reopen', () => {
  it('persists edits across close and reopen, with a backup on open', async () => {
    const dir = join(temp, 'Trip');
    unwrap(await service.create(dir));
    unwrap(await service.applyEdit({ type: 'project.rename', name: 'Porto' }, 'user'));
    unwrap(await service.close());
    expect(service.snapshot()).toBeNull();
    expect(published.at(-1)).toBeNull();

    const renamed = join(temp, 'Porto'); // the folder follows the project's name
    const reopened = unwrap(await service.open(renamed));
    expect(reopened.name).toBe('Porto');
    expect(reopened.history.canUndo).toBe(true);
    expect(reopened.history.undoLabel).toBe('Rename Project');
    expect(readdirSync(join(renamed, 'backups')).filter((f) => f.endsWith('.sqlite'))).toHaveLength(
      1,
    );
  });

  it('accepts the project.sqlite file path as well as the folder', async () => {
    const dir = join(temp, 'ByFile');
    unwrap(await service.create(dir));
    unwrap(await service.close());
    expect(unwrap(await service.open(join(dir, 'project.sqlite'))).path).toBe(dir);
  });

  it('reports a folder without a project', async () => {
    const dir = join(temp, 'empty');
    mkdirSync(dir);
    expect(errorCode(await service.open(dir))).toBe('NOT_FOUND');
  });

  it('refuses a project saved by a newer app version without modifying it', async () => {
    const dir = join(temp, 'Future');
    unwrap(await service.create(dir));
    unwrap(await service.close());
    const raw = new DatabaseSync(join(dir, 'project.sqlite'));
    raw.exec('PRAGMA user_version = 999');
    raw.close();

    expect(errorCode(await service.open(dir))).toBe('UNSUPPORTED');
    expect(readdirSync(join(dir, 'backups'))).toEqual([]);
    expect(service.snapshot()).toBeNull();
  });

  it('recreates missing standard subfolders on open', async () => {
    const dir = join(temp, 'Pruned');
    unwrap(await service.create(dir));
    unwrap(await service.close());
    rmSync(join(dir, 'cache'), { recursive: true });
    unwrap(await service.open(dir));
    expect(existsSync(join(dir, 'cache/thumbnails'))).toBe(true);
  });
});

describe('edit history', () => {
  it('undoes and redoes renames', async () => {
    unwrap(await service.create(join(temp, 'One')));
    unwrap(await service.applyEdit({ type: 'project.rename', name: 'Two' }, 'user'));
    unwrap(await service.applyEdit({ type: 'project.rename', name: 'Three' }, 'user'));

    expect(unwrap(await service.undo()).name).toBe('Two');
    expect(unwrap(await service.undo()).name).toBe('One');
    const atStart = unwrap(await service.redo());
    expect(atStart.name).toBe('Two');
    expect(atStart.history).toMatchObject({ canUndo: true, canRedo: true });
    expect(unwrap(await service.redo()).name).toBe('Three');
    expect(errorCode(await service.redo())).toBe('VALIDATION');
  });

  it('discards the redo stack when a new edit is made', async () => {
    unwrap(await service.create(join(temp, 'A')));
    unwrap(await service.applyEdit({ type: 'project.rename', name: 'B' }, 'user'));
    unwrap(await service.undo());
    const after = unwrap(await service.applyEdit({ type: 'project.rename', name: 'C' }, 'user'));
    expect(after.history.canRedo).toBe(false);
    expect(unwrap(await service.undo()).name).toBe('A');
  });

  it('records nothing for a no-op edit', async () => {
    unwrap(await service.create(join(temp, 'Same')));
    const snapshot = unwrap(
      await service.applyEdit({ type: 'project.rename', name: 'Same' }, 'user'),
    );
    expect(snapshot.history.canUndo).toBe(false);
  });

  it('rejects invalid commands without changing anything', async () => {
    unwrap(await service.create(join(temp, 'Valid')));
    expect(errorCode(await service.applyEdit({ type: 'project.rename', name: '' }, 'user'))).toBe(
      'VALIDATION',
    );
    expect(errorCode(await service.applyEdit({ type: 'clip.delete' }, 'ai'))).toBe('VALIDATION');
    expect(service.snapshot()?.name).toBe('Valid');
  });

  it('requires an open project', async () => {
    expect(errorCode(await service.undo())).toBe('VALIDATION');
  });
});

describe('the project folder', () => {
  it('takes the project’s new name, and its old one again on undo', async () => {
    unwrap(await service.create(join(temp, 'Untitled')));
    unwrap(await service.applyEdit({ type: 'project.rename', name: 'first-video-pool' }, 'user'));
    expect(existsSync(join(temp, 'Untitled'))).toBe(false);
    expect(existsSync(join(temp, 'first-video-pool', 'project.sqlite'))).toBe(true);
    expect(service.currentTarget()?.dir).toBe(join(temp, 'first-video-pool'));
    expect(store.listRecents().map((recent) => recent.path)).toEqual([
      join(temp, 'first-video-pool'),
    ]);
    // Edits keep working in the renamed folder.
    unwrap(await service.applyEdit({ type: 'project.rename', name: 'Lisbon' }, 'user'));
    unwrap(await service.undo());
    expect(service.currentTarget()?.dir).toBe(join(temp, 'first-video-pool'));
    unwrap(await service.undo());
    expect(service.currentTarget()?.dir).toBe(join(temp, 'Untitled'));
    unwrap(await service.close());
    expect(unwrap(await service.open(join(temp, 'Untitled'))).name).toBe('Untitled');
  });

  it('keeps its name when another folder already has the new one', async () => {
    mkdirSync(join(temp, 'Taken'));
    writeFileSync(join(temp, 'Taken', 'other.txt'), 'not ours');
    unwrap(await service.create(join(temp, 'Mine')));
    expect(
      unwrap(await service.applyEdit({ type: 'project.rename', name: 'Taken' }, 'user')).name,
    ).toBe('Taken');
    expect(service.currentTarget()?.dir).toBe(join(temp, 'Mine'));
    expect(readdirSync(join(temp, 'Taken'))).toEqual(['other.txt']);
  });

  it('closes a project whose folder was moved outside the app, and writes nothing to the old path', async () => {
    const dir = join(temp, 'Untitled');
    unwrap(await service.create(dir));
    expect(unwrap(await service.closeIfMoved())).toBeNull();
    renameSync(dir, join(temp, 'Renamed in Finder'));
    expect(service.targetFor(dir)).toBeNull(); // jobs started earlier stop writing
    expect(unwrap(await service.closeIfMoved())).toBe('Untitled');
    expect(service.currentTarget()).toBeNull();
    expect(published[published.length - 1]).toBeNull();
    expect(existsSync(dir)).toBe(false);
    expect(store.listRecents()).toEqual([]);
    expect(unwrap(await service.open(join(temp, 'Renamed in Finder'))).name).toBe('Untitled');
  });
});

describe('saveAs', () => {
  it('copies the project to a new folder and switches to it, keeping the original', async () => {
    const original = join(temp, 'Original');
    const copy = join(temp, 'Copy');
    unwrap(await service.create(original));
    unwrap(await service.applyEdit({ type: 'project.rename', name: 'Edited' }, 'user'));

    const snapshot = unwrap(await service.saveAs(copy));
    expect(snapshot.path).toBe(copy);
    expect(snapshot.name).toBe('Edited');
    expect(snapshot.history.canUndo).toBe(true);

    unwrap(await service.applyEdit({ type: 'project.rename', name: 'Only in copy' }, 'user'));
    unwrap(await service.close());
    // The original's folder took its new name; the copy's (chosen by the user) kept "Copy".
    expect(unwrap(await service.open(join(temp, 'Edited'))).name).toBe('Edited');
  });
});

describe('backups', () => {
  it('keeps only the newest ten', async () => {
    const dir = join(temp, 'Backups');
    unwrap(await service.create(dir));
    const db = new DatabaseSync(join(dir, 'project.sqlite'));
    for (let index = 0; index < 12; index++) {
      await backupProject(db, dir, new Date(Date.UTC(2026, 0, 1, 0, 0, index)));
    }
    db.close();
    const backups = readdirSync(join(dir, 'backups')).sort();
    expect(backups).toHaveLength(10);
    expect(backups[0]).toBe('project-20260101-000002000.sqlite');
  });
});

describe('concurrency', () => {
  it('serialises overlapping operations', async () => {
    unwrap(await service.create(join(temp, 'Busy')));
    const results = await Promise.all([
      service.applyEdit({ type: 'project.rename', name: 'X' }, 'user'),
      service.applyEdit({ type: 'project.rename', name: 'Y' }, 'user'),
      service.undo(),
    ]);
    expect(results.map((result) => result.ok)).toEqual([true, true, true]);
    expect(service.snapshot()?.name).toBe('X');
  });
});
