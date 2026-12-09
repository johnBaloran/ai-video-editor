import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { launchApp, makeTempDir, sendMenuAction, stubOpenDialog, stubSaveDialog } from './helpers';

/** Two tiny clips generated with FFmpeg (PATH or Homebrew). */
function makeCard(root: string): void {
  mkdirSync(root, { recursive: true });
  const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg'].find(
    (candidate) => {
      try {
        execFileSync(candidate, ['-version']);
        return true;
      } catch {
        return false;
      }
    },
  );
  if (ffmpeg === undefined) {
    throw new Error('E2E media tests need FFmpeg: brew install ffmpeg');
  }
  const run = (args: string[]): void => {
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  };
  run([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=30000/1001',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000',
    '-t',
    '3',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    join(root, 'DJI_0001.MP4'),
  ]);
  run(['-f', 'lavfi', '-i', 'sine=frequency=220', '-t', '2', join(root, 'ambience.wav')]);
}

test('import a folder → thumbnails → preview with frame stepping → organise', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();

  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Trip'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await expect(page.getByText('No media imported yet')).toBeVisible();

  // Import through the menu path (⇧⌘I).
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  const clip = page.getByRole('option', { name: 'DJI_0001.MP4' });
  await expect(clip).toBeVisible();
  await expect(page.getByRole('option', { name: 'ambience.wav' })).toBeVisible();

  // Thumbnail is served through the ave-media: protocol (proves CSP + protocol work).
  const thumbnail = clip.locator('img');
  await expect(thumbnail).toBeVisible({ timeout: 15_000 });
  expect(await thumbnail.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  // Inspector shows real metadata for the selection.
  await clip.click();
  const inspector = page.getByRole('region', { name: 'Inspector' });
  await expect(inspector).toContainText('640×360');
  await expect(inspector).toContainText('29.97 fps');
  await expect(inspector).toContainText('AAC · 48 kHz');

  // Open in the viewer and step frames (29.97 → drop-frame timecode).
  await clip.dblclick();
  const viewer = page.getByTestId('source-viewer');
  const video = viewer.locator('video');
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), {
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(2);
  const timecode = page.getByTestId('viewer-timecode');
  await expect(timecode).toHaveText('00:00:00;00');
  await page.getByRole('button', { name: 'Next frame' }).click();
  await page.getByRole('button', { name: 'Next frame' }).click();
  await expect(timecode).toHaveText('00:00:00;02');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(timecode).toHaveText('00:00:00;12');
  // Seeking works (Range requests through the protocol).
  expect(await video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(
    0.3,
  );

  // Favourite it from the inspector, then undo through the menu.
  await inspector.getByRole('button', { name: 'Add to favourites' }).click();
  await expect(clip.getByLabel('Favourite')).toBeVisible();
  await sendMenuAction(app, 'edit.undo');
  await expect(clip.getByLabel('Favourite')).toHaveCount(0);

  // Search filters the browser.
  await page.getByRole('searchbox', { name: 'Search media' }).fill('ambience');
  await expect(page.getByRole('option', { name: 'DJI_0001.MP4' })).toHaveCount(0);
  await expect(page.getByRole('option', { name: 'ambience.wav' })).toBeVisible();

  await app.close();
});
