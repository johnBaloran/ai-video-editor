import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  dropMedia,
  launchApp,
  makeShotsClip,
  makeTempDir,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
  waitForBackgroundTasks,
} from './helpers';

test('footage analysis: shots with key frames and camera moves, and a hidden cut point to jump to', async () => {
  test.setTimeout(90_000);
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  mkdirSync(card, { recursive: true });
  makeShotsClip(join(card, 'shots.mp4'));
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Analysis'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 1 item');
  await waitForBackgroundTasks(page);

  await page.getByRole('option', { name: 'shots.mp4' }).click();
  const shots = page.getByRole('region', { name: 'Shots' });
  await shots.getByRole('button', { name: 'Analyse shots' }).click();
  const list = shots.getByRole('list', { name: 'Shot list' }).getByRole('listitem');
  await expect(list).toHaveCount(3, { timeout: 30_000 });
  await expect(list.nth(0)).toContainText('00:00:00:00 – 00:00:02:00');
  await expect(list.nth(0)).toContainText('Still');
  await expect(list.nth(1)).toContainText('Pans right');
  await expect(list.nth(1)).toContainText('Steady');
  // The key frame is shown, cut from the contact sheet.
  const tile = list.nth(1).locator('span[aria-hidden="true"]');
  await expect(tile).toHaveCSS('background-image', /ave-media:\/\/shotsheet\//);

  // The covered lens is offered as a cut point; clicking it shows that frame in the Source viewer.
  await shots.getByRole('button', { name: 'Lens covered · 00:00:04:20' }).click();
  await expect(page.getByTestId('viewer-timecode')).toHaveText('00:00:04:20');
  // A shot jumps to its key frame (inside the shot).
  await list.nth(1).getByRole('button').click();
  await expect(page.getByTestId('viewer-timecode')).toHaveText(/00:00:0[23]:\d\d/);

  // Search finds moments in the footage by what's in them, not just file names.
  const search = page.getByLabel('Search media');
  await search.fill('camera pans right');
  const moments = page.getByRole('region', { name: 'Moments in your footage' });
  await expect(moments.getByRole('button')).toHaveCount(1);
  await expect(moments).toContainText('00:00:02:00');
  await search.fill('lens covered');
  await expect(moments.getByRole('button')).toHaveCount(1);
  await moments.getByRole('button').click();
  await expect(page.getByTestId('viewer-timecode')).toHaveText('00:00:04:20');
  await search.fill('');
  await expect(moments).toHaveCount(0);

  // On the timeline, split inside the pan: the cut between the halves continues the same move.
  const timeline = page.getByTestId('timeline');
  await dropMedia(page, 'shots.mp4', 'lane-V1', { x: 4, y: 20 });
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 201, y: 10 } });
  await expect(timeline.getByTestId('timeline-timecode')).toHaveText('00:00:03:10');
  await timeline.getByRole('button', { name: 'Split at playhead' }).click();
  await timeline.getByRole('button', { name: 'Video clip shots.mp4' }).first().click();
  await expect(page.getByRole('region', { name: 'Cut flow' }).getByTestId('cut-flow')).toHaveText(
    'Pans right → Pans right · Smooth — both move the same way',
  );
  await app.close();
});
