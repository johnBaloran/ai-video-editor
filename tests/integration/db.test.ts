import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, describe, expect, it } from 'vitest';

import { AppStore } from '../../src/main/app-store';
import { checkSupportedVersion, latestVersion, migrate } from '../../src/main/db/migrate';
import type { Migration } from '../../src/main/db/migrate';
import { APP_MIGRATIONS, PROJECT_MIGRATIONS } from '../../src/main/db/migrations';
import { NEUTRAL_COLOUR } from '../../src/shared/colour/grade';
import { DEFAULT_TEXT_STYLE } from '../../src/shared/text/styles';
import { getUserVersion, transaction } from '../../src/main/db/sqlite';

const temp = mkdtempSync(join(tmpdir(), 'ave-db-'));
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

const TWO_STEP: readonly Migration[] = [
  { version: 1, name: 'a', sql: 'CREATE TABLE a (x INTEGER) STRICT;' },
  { version: 2, name: 'b', sql: 'ALTER TABLE a ADD COLUMN y TEXT;' },
];

describe('migrate', () => {
  it('applies every migration to an empty database', () => {
    for (const migrations of [PROJECT_MIGRATIONS, APP_MIGRATIONS]) {
      const db = new DatabaseSync(':memory:');
      const result = migrate(db, migrations, 'test');
      expect(result).toEqual({ ok: true, value: { from: 0, to: migrations.length } });
      expect(getUserVersion(db)).toBe(migrations.length);
      db.close();
    }
  });

  it('upgrades from the previous version and is idempotent', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, TWO_STEP.slice(0, 1), 'test');
    expect(migrate(db, TWO_STEP, 'test')).toEqual({ ok: true, value: { from: 1, to: 2 } });
    expect(migrate(db, TWO_STEP, 'test')).toEqual({ ok: true, value: { from: 2, to: 2 } });
    db.prepare('INSERT INTO a (x, y) VALUES (1, ?)').run('ok');
    db.close();
  });

  it('refuses a database from a newer app version without changing it', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, TWO_STEP, 'test');
    const result = checkSupportedVersion(db, TWO_STEP.slice(0, 1), 'project');
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error.code).toBe('UNSUPPORTED');
    expect(getUserVersion(db)).toBe(2);
    db.close();
  });

  it('rolls back a failing migration', () => {
    const db = new DatabaseSync(':memory:');
    const broken: readonly Migration[] = [
      { version: 1, name: 'bad', sql: 'CREATE TABLE ok (x); CREATE TABLE ok (x);' },
    ];
    expect(() => migrate(db, broken, 'test')).toThrow();
    expect(getUserVersion(db)).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'ok'").get()).toBeUndefined();
    db.close();
  });

  it('rejects migration lists with gaps', () => {
    expect(() => latestVersion([{ version: 2, name: 'gap', sql: '' }])).toThrow(/expected 1/);
  });
});

describe('transaction', () => {
  it('rolls back on throw', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t (x INTEGER)');
    expect(() =>
      transaction(db, () => {
        db.exec('INSERT INTO t VALUES (1)');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 0 });
    db.close();
  });
});

describe('AppStore', () => {
  it('stores recents newest first and keeps them updated', () => {
    const store = AppStore.open(join(temp, 'app.sqlite'));
    store.touchRecent('/a', 'A', new Date('2026-01-01T00:00:00Z'));
    store.touchRecent('/b', 'B', new Date('2026-01-02T00:00:00Z'));
    store.touchRecent('/a', 'A renamed', new Date('2026-01-03T00:00:00Z'));

    const recents = store.listRecents();
    expect(recents.map((recent) => [recent.path, recent.name])).toEqual([
      ['/a', 'A renamed'],
      ['/b', 'B'],
    ]);
    expect(recents.every((recent) => !recent.available)).toBe(true); // no project.sqlite there
    expect(store.isRecent('/b')).toBe(true);
    store.removeRecent('/b');
    expect(store.isRecent('/b')).toBe(false);
    store.close();
  });

  it('caps the recents list', () => {
    const store = AppStore.open(join(temp, 'cap.sqlite'));
    for (let index = 0; index < 30; index++) {
      store.touchRecent(`/p${String(index)}`, 'P', new Date(Date.UTC(2026, 0, 1, 0, index)));
    }
    const recents = store.listRecents();
    expect(recents).toHaveLength(20);
    expect(recents[0]?.path).toBe('/p29');
    store.close();
  });

  it('remembers assistant decisions, newest first, keeping the latest 200', () => {
    const store = AppStore.open(join(temp, 'decisions.sqlite'));
    for (let index = 0; index < 205; index++) {
      store.recordDecision({
        title: `Proposal ${String(index)}`,
        labels: ['Trim'],
        outcome: index % 2 === 0 ? 'applied' : 'rejected',
        approved: 1,
        rejected: 0,
      });
    }
    const decisions = store.decisions();
    expect(decisions).toHaveLength(200);
    expect(decisions[0]).toEqual({
      title: 'Proposal 204',
      labels: ['Trim'],
      outcome: 'applied',
      approved: 1,
      rejected: 0,
    });
    expect(store.decisions(3).map((d) => d.title)).toEqual([
      'Proposal 204',
      'Proposal 203',
      'Proposal 202',
    ]);
    store.close();
  });

  it('round-trips typed preferences across reopen', () => {
    const path = join(temp, 'prefs.sqlite');
    const first = AppStore.open(path);
    expect(first.getPreference('ffmpegDir')).toBeUndefined();
    first.setPreference('ffmpegDir', '/opt/ffmpeg/bin');
    first.close();

    const second = AppStore.open(path);
    expect(second.getPreference('ffmpegDir')).toBe('/opt/ffmpeg/bin');
    second.setPreference('ffmpegDir', null);
    expect(second.getPreference('ffmpegDir')).toBeNull();
    second.close();
  });
});

describe('reference and recipe migrations', () => {
  it('v6 rebuilds derived_assets without losing rows, and allows the analysis kind', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    expect(migrate(db, PROJECT_MIGRATIONS.slice(0, 5), 'project').ok).toBe(true);
    db.prepare(
      `INSERT INTO media (id, path, file_name, size_bytes, mtime_ms, content_hash, kind, info_json, probe_json, imported_at)
       VALUES ('m1', '/a.mp4', 'a.mp4', 1, 0, 'h', 'video', '{}', '{}', '2026-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      "INSERT INTO derived_assets (media_id, kind, status, file, error, updated_at) VALUES ('m1', 'thumbnail', 'ready', 'cache/thumbnails/m1.jpg', NULL, '2026-01-01T00:00:00.000Z')",
    ).run();
    expect(migrate(db, PROJECT_MIGRATIONS, 'project').ok).toBe(true);
    expect(db.prepare('SELECT media_id, kind, status, file FROM derived_assets').all()).toEqual([
      { media_id: 'm1', kind: 'thumbnail', status: 'ready', file: 'cache/thumbnails/m1.jpg' },
    ]);
    db.prepare(
      "INSERT INTO derived_assets (media_id, kind, status, updated_at) VALUES ('m1', 'analysis', 'pending', '2026-01-02T00:00:00.000Z')",
    ).run();
    expect(() =>
      db
        .prepare(
          "INSERT INTO derived_assets (media_id, kind, status, updated_at) VALUES ('m1', 'bogus', 'pending', 'x')",
        )
        .run(),
    ).toThrow(/CHECK constraint/);
    // The rebuilt table still cascades when media is removed.
    db.prepare("DELETE FROM media WHERE id = 'm1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM derived_assets').get()).toEqual({ n: 0 });
    db.close();
  });

  it('app v4 keeps saved text styles across a reopen', () => {
    const path = join(temp, 'styles-app.sqlite');
    const first = AppStore.open(path);
    const saved = first.saveTextStyle(
      ' Forest titles ',
      DEFAULT_TEXT_STYLE,
      new Date('2026-12-10T12:00:00Z'),
    );
    expect(saved.name).toBe('Forest titles');
    first.close();
    const second = AppStore.open(path);
    expect(second.textStyles()).toEqual([saved]);
    second.deleteTextStyle(saved.id);
    expect(second.textStyles()).toEqual([]);
    second.close();
  });

  it('v12 rebuilds media for images without cascading away its tags, clips or caches', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    expect(migrate(db, PROJECT_MIGRATIONS.slice(0, 11), 'project').ok).toBe(true);
    db.prepare(
      `INSERT INTO media (id, path, file_name, size_bytes, mtime_ms, content_hash, kind, info_json, probe_json, imported_at, role)
       VALUES ('m1', '/a.mp4', 'a.mp4', 1, 0, 'h', 'video', '{}', '{}', '2026-01-01T00:00:00.000Z', 'reference')`,
    ).run();
    db.prepare("INSERT INTO media_tags (media_id, tag) VALUES ('m1', 'woods')").run();
    db.prepare(
      "INSERT INTO derived_assets (media_id, kind, status, updated_at) VALUES ('m1', 'thumbnail', 'ready', 'x')",
    ).run();
    db.prepare(
      "INSERT INTO sequences (id, name, settings_json, created_at) VALUES ('s1', 'S', '{}', 'x')",
    ).run();
    db.prepare(
      "INSERT INTO tracks (id, sequence_id, kind, idx, name, locked, hidden, muted) VALUES ('t1', 's1', 'video', 0, 'V1', 0, 0, 0)",
    ).run();
    db.prepare(
      "INSERT INTO clips (id, track_id, media_id, start, duration, source_in) VALUES ('c1', 't1', 'm1', 0, 10, 0)",
    ).run();

    expect(migrate(db, PROJECT_MIGRATIONS, 'project').ok).toBe(true);
    const count = (table: string): unknown =>
      db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
    for (const table of ['media', 'media_tags', 'derived_assets', 'clips']) {
      expect(count(table)).toEqual({ n: 1 });
    }
    expect(db.prepare('SELECT role FROM media').get()).toEqual({ role: 'reference' });
    // Images are now allowed, and foreign keys are enforced again afterwards.
    db.prepare(
      `INSERT INTO media (id, path, file_name, size_bytes, mtime_ms, content_hash, kind, info_json, probe_json, imported_at)
       VALUES ('m2', '/logo.png', 'logo.png', 1, 0, 'h2', 'image', '{}', '{}', 'x')`,
    ).run();
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    expect(() =>
      db.prepare("INSERT INTO media_tags (media_id, tag) VALUES ('nope', 'x')").run(),
    ).toThrow(/FOREIGN KEY/);
    db.close();
  });

  it('app v2 adds templates to an existing app database, keeping its data', () => {
    const path = join(temp, 'old-app.sqlite');
    const old = new DatabaseSync(path);
    expect(migrate(old, APP_MIGRATIONS.slice(0, 1), 'app').ok).toBe(true);
    old
      .prepare("INSERT INTO preferences (key, value_json) VALUES ('ffmpegDir', '\"/opt/x\"')")
      .run();
    old.close();
    const store = AppStore.open(path);
    expect(store.templates()).toEqual([]);
    expect(store.getPreference('ffmpegDir')).toBe('/opt/x');
    store.close();
  });

  it('app v3 adds grade presets; they survive a reopen and can be deleted', () => {
    const path = join(temp, 'presets-app.sqlite');
    const old = new DatabaseSync(path);
    expect(migrate(old, APP_MIGRATIONS.slice(0, 2), 'app').ok).toBe(true);
    old.close();
    const first = AppStore.open(path);
    expect(first.gradePresets()).toEqual([]);
    const warm = { ...NEUTRAL_COLOUR, temperature: 30, contrast: 12 };
    const saved = first.saveGradePreset('  Forest walk ', warm, new Date('2026-12-10T10:00:00Z'));
    expect(saved.name).toBe('Forest walk');
    first.close();

    const second = AppStore.open(path);
    expect(second.gradePresets()).toEqual([saved]);
    second.deleteGradePreset(saved.id);
    expect(second.gradePresets()).toEqual([]);
    second.close();
  });
});
