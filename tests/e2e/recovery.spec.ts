import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, test } from '@playwright/test';

import {
  launchApp,
  makeCard,
  makeTempDir,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
} from './helpers';

/**
 * Fires edits through the same IPC channel the UI uses, one after another, counting the ones
 * main confirmed. Runs in the renderer (as a string, so it needs no renderer types here).
 */
const EDIT_BURST = `(async () => {
  const timeline = await window.api.invoke('timeline:get', {});
  const library = await window.api.invoke('library:get', {});
  const sequence = timeline.value.sequences[0];
  const track = (name) => sequence.tracks.find((t) => t.name === name).id;
  const media = library.value.media.find((m) => m.fileName === 'DJI_0001.MP4');
  window.__committed = 0;
  void (async () => {
    for (let i = 0; i < 300; i++) {
      const result = await window.api.invoke('edit:apply', {
        command: {
          type: 'timeline.addClips',
          sequenceId: sequence.sequence.id,
          mode: 'overwrite',
          at: i * 100,
          items: [{ mediaId: media.id, sourceIn: 0, sourceOut: 60, videoTrackId: track('V1'), audioTrackId: track('A1') }],
          newIds: Array.from({ length: 8 }, () => crypto.randomUUID()),
        },
      });
      if (result.ok) window.__committed = i + 1;
    }
  })();
})()`;

const CLIP_STARTS = `window.api.invoke('timeline:get', {}).then((r) =>
  r.value.sequences[0].clips.map((c) => c.start).sort((a, b) => a - b))`;

const UNDO_ALL = `(async () => {
  let undone = 0;
  while ((await window.api.invoke('edit:undo', {})).ok) undone++;
  return undone;
})()`;

test('killing the app mid-edit loses nothing that was confirmed, and the project stays valid', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const userData = makeTempDir('ave-e2e-userdata-');
  const projectDir = join(makeTempDir('ave-e2e-projects-'), 'Crash');

  const first = await launchApp(userData);
  const page = await first.firstWindow();
  await stubSaveDialog(first, projectDir);
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(first, [card]);
  await sendMenuAction(first, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  await page.evaluate(EDIT_BURST);
  await expect
    .poll(() => page.evaluate('window.__committed'), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(15);
  const committed = Number(await page.evaluate('window.__committed'));
  // Hard kill mid-burst: no quit handlers, no clean database close.
  const exited = new Promise((resolve) => first.process().once('exit', resolve));
  first.process().kill('SIGKILL');
  await exited;
  expect(committed).toBeLessThan(300); // it really was mid-burst

  // The database file is intact (SQLite recovers its write-ahead log on open).
  const db = new DatabaseSync(join(projectDir, 'project.sqlite'));
  expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  db.close();

  // Relaunch and reopen from recents.
  const second = await launchApp(userData);
  const picker = await second.firstWindow();
  await picker.getByRole('button', { name: 'Open Crash' }).click();
  await expect(picker.getByTestId('timeline')).toBeVisible();

  // Every confirmed edit is there. A few more may have committed between reading the counter
  // and the kill landing; that's fine — what matters is that nothing confirmed is lost and that
  // each recovered edit is whole.
  const starts: unknown = await picker.evaluate(CLIP_STARTS);
  expect(Array.isArray(starts)).toBe(true);
  const recovered = Array.isArray(starts) ? starts.length / 2 : 0;
  expect(recovered).toBeGreaterThanOrEqual(committed);
  expect(recovered).toBeLessThanOrEqual(300);
  // Each edit is whole: picture and sound together, at the right place.
  expect(starts).toEqual(Array.from({ length: recovered }, (_, i) => [i * 100, i * 100]).flat());

  // History matches the state: undoing every step returns to an empty timeline.
  expect(await picker.evaluate(UNDO_ALL)).toBe(recovered);
  expect(await picker.evaluate(CLIP_STARTS)).toEqual([]);

  await second.close();
});
