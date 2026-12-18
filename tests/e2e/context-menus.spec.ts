import { join } from 'node:path';

import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

import {
  dropMedia,
  lastContextMenu,
  launchApp,
  makeCard,
  makeTempDir,
  sendMenuAction,
  stubContextMenu,
  stubOpenDialog,
  stubSaveDialog,
  waitForBackgroundTasks,
} from './helpers';

/** A project with the card imported and DJI_0001 (picture + linked sound) on the timeline. */
async function projectWithClip(): Promise<{ app: ElectronApplication; page: Page }> {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  // The same window size everywhere: on a small screen the timeline scrolls, and lanes move.
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Menus'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  await waitForBackgroundTasks(page);
  await dropMedia(page, 'DJI_0001.MP4', 'lane-V1', { x: 4, y: 20 });
  await expect(page.getByTestId('timeline').getByTestId('timeline-clip')).toHaveCount(2);
  return { app, page };
}

test('right-click a clip → Split at playhead → undo; the blade cuts where clicked', async () => {
  const { app, page } = await projectWithClip();
  const timeline = page.getByTestId('timeline');
  const clips = timeline.getByTestId('timeline-clip');
  const picture = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' }).first();
  const sound = timeline.getByRole('button', { name: 'Audio clip DJI_0001.MP4' }).first();

  // Playhead one second in (2 px per frame), then right-click the picture and split.
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 61, y: 10 } });
  await stubContextMenu(app, 'Split at playhead');
  await picture.click({ button: 'right' });
  await expect(clips).toHaveCount(4); // picture and its linked sound
  const offered = await lastContextMenu(app);
  expect(offered.map((entry) => entry.label)).toContain('Unlink audio');
  expect(offered.find((entry) => entry.label === 'Copy grade')).toMatchObject({
    enabled: false,
    toolTip: 'This clip has no grade',
  });
  expect(offered.find((entry) => entry.label === 'Speed › Normal (100%)')).toBeDefined();
  await sendMenuAction(app, 'edit.undo');
  await expect(clips).toHaveCount(2);

  // Dismissing the menu changes nothing.
  await stubContextMenu(app, null);
  await sound.click({ button: 'right' });
  await expect(clips).toHaveCount(2);
  expect((await lastContextMenu(app)).map((entry) => entry.label)).toContain('Fade in (1 s)');

  // A track (header or empty space): paste needs something copied first, and says so.
  await stubContextMenu(app, null);
  await timeline.getByRole('group', { name: 'Track V2' }).click({ button: 'right' });
  expect((await lastContextMenu(app)).find((entry) => entry.label === 'Paste')).toMatchObject({
    enabled: false,
    toolTip: 'Copy clips first (⌘C)',
  });

  // Blade (B): a click cuts the clip and its linked sound where clicked (frame 20).
  await timeline.focus();
  await page.keyboard.press('b');
  await expect(timeline.getByRole('button', { name: /^Blade \(B\)/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await picture.click({ position: { x: 40, y: 30 } });
  await expect(clips).toHaveCount(4);
  await sendMenuAction(app, 'edit.undo');
  await expect(clips).toHaveCount(2);
  // ⌥-click cuts only the track clicked: the sound splits, the picture stays whole.
  await sound.click({ position: { x: 40, y: 30 }, modifiers: ['Alt'] });
  await expect(clips).toHaveCount(3);
  await expect(timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' })).toHaveCount(1);
  await timeline.focus();
  await page.keyboard.press('v');
  await expect(timeline.getByRole('button', { name: /^Blade \(B\)/ })).toHaveAttribute(
    'aria-pressed',
    'false',
  );

  await app.close();
});

test('right-click media: rename (the file keeps its name), act on every selected item', async () => {
  const { app, page } = await projectWithClip();

  // Rename: shown everywhere in the app, undoable.
  await stubContextMenu(app, 'Rename…');
  await page.getByRole('option', { name: 'DJI_0001.MP4' }).click({ button: 'right' });
  const dialog = page.getByRole('dialog', { name: 'Rename' });
  await dialog.getByLabel('Name').fill('Beach walk');
  await dialog.getByRole('button', { name: 'Rename' }).click();
  await expect(page.getByRole('option', { name: 'Beach walk' })).toBeVisible();
  await expect(
    page.getByTestId('timeline').getByRole('button', { name: 'Video clip Beach walk' }),
  ).toBeVisible();
  await sendMenuAction(app, 'edit.undo');
  await expect(page.getByRole('option', { name: 'DJI_0001.MP4' })).toBeVisible();

  // Both selected: the menu counts what each job works on; Analyse shots runs on the video.
  await page.getByRole('option', { name: 'DJI_0001.MP4' }).click();
  await page.getByRole('option', { name: 'ambience.wav' }).click({ modifiers: ['Shift'] });
  await stubContextMenu(app, 'Analyse shots (1)');
  await page.getByRole('option', { name: 'ambience.wav' }).click({ button: 'right' });
  const offered = await lastContextMenu(app);
  expect(offered.map((entry) => entry.label)).toEqual(
    expect.arrayContaining(['Transcribe (2)', 'Analyse shots (1)', 'Remove from project (2)']),
  );
  expect(offered.find((entry) => entry.label === 'Rename…')).toMatchObject({
    enabled: false,
    toolTip: 'Rename one item at a time',
  });
  await waitForBackgroundTasks(page);
  await page.getByRole('option', { name: 'DJI_0001.MP4' }).click();
  await expect(page.getByRole('list', { name: 'Shot list' })).toBeVisible({ timeout: 30_000 });

  await app.close();
});
