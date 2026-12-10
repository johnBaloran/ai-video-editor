import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  launchApp,
  makeCard,
  makeTempDir,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
} from './helpers';

test('drag media to the timeline → split at playhead → undo/redo → ripple delete → lock', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();

  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Cut'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  const clips = timeline.getByTestId('timeline-clip');
  await expect(timeline.getByRole('group', { name: 'Track V1' })).toBeVisible();
  await expect(clips).toHaveCount(0);

  // Drag from the media browser onto V1: picture on V1, sound on A1, linked.
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  await expect(clips).toHaveCount(2);
  await expect(timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' })).toBeVisible();
  await expect(timeline.getByRole('button', { name: 'Audio clip DJI_0001.MP4' })).toBeVisible();

  // Put the playhead 30 frames in (2 px per frame) and split both linked clips there.
  const ruler = timeline.getByTestId('timeline-ruler');
  await ruler.click({ position: { x: 61, y: 10 } });
  await expect(timeline.getByTestId('timeline-timecode')).toHaveText('00:00:01:00');
  await timeline.getByRole('button', { name: 'Split at playhead' }).click();
  await expect(clips).toHaveCount(4);

  await sendMenuAction(app, 'edit.undo');
  await expect(clips).toHaveCount(2);
  await sendMenuAction(app, 'edit.redo');
  await expect(clips).toHaveCount(4);

  // Select the first video half; ripple delete removes it and its linked sound, closing the gap.
  await timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' }).first().click();
  await timeline.getByRole('button', { name: 'Ripple delete selected clips' }).click();
  await expect(clips).toHaveCount(2);
  const remaining = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  expect(await remaining.evaluate((element: HTMLElement) => element.style.left)).toBe('0px');

  // Drag the remaining video clip 50 px (25 frames) right: its linked sound follows.
  const box = await remaining.boundingBox();
  if (box === null) {
    throw new Error('Clip not laid out');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 50, box.y + 30, { steps: 5 });
  await page.mouse.up();
  await expect(remaining).toHaveCSS('left', '50px');
  await expect(timeline.getByRole('button', { name: 'Audio clip DJI_0001.MP4' })).toHaveCSS(
    'left',
    '50px',
  );

  // Trim its end 20 px (10 frames) shorter by the handle.
  const before = await remaining.evaluate((element: HTMLElement) => element.offsetWidth);
  const moved = await remaining.boundingBox();
  if (moved === null) {
    throw new Error('Clip not laid out');
  }
  await page.mouse.move(moved.x + moved.width - 2, moved.y + 30);
  await page.mouse.down();
  await page.mouse.move(moved.x + moved.width - 22, moved.y + 30, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(() => remaining.evaluate((element: HTMLElement) => element.offsetWidth))
    .toBe(before - 20);

  // Locking A1 is undoable state on the track.
  const lock = timeline.getByRole('button', { name: 'Lock A1' });
  await lock.click();
  await expect(timeline.getByRole('button', { name: 'Unlock A1' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await app.close();
});

test('timeline playback: plays across a cut with picture and sound in sync', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Play'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  // Add a sound-only clip on A2 and split the picture at 1 s, so playback crosses a cut.
  await page
    .getByRole('option', { name: 'ambience.wav' })
    .dragTo(timeline.getByTestId('lane-A2'), { targetPosition: { x: 4, y: 20 } });
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 61, y: 10 } });
  // With nothing selected, Split cuts everything under the playhead (picture, its sound, A2).
  await timeline.getByRole('button', { name: 'Split at playhead' }).click();
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(6);

  // Scrubbing switched the viewer to the timeline; go back to the start and play ~1.5 s.
  await expect(page.getByRole('tab', { name: 'Timeline' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const program = page.getByTestId('program-viewer');
  await program.getByRole('button', { name: 'Go to start' }).click();
  const canvas = page.getByTestId('program-canvas');
  /** Checksum of the whole frame (FFmpeg's test pattern only moves in parts of the picture). */
  const frameChecksum = (): Promise<number> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data;
      let sum = 0;
      for (let index = 0; index < (data?.length ?? 0); index += 16) {
        sum = (sum * 31 + (data?.[index] ?? 0)) % 1_000_000_007;
      }
      return sum;
    });
  const centrePixel = (): Promise<number[]> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element
        .getContext('2d')
        ?.getImageData(element.width / 2, element.height / 2, 1, 1).data;
      return data === undefined ? [] : [...data];
    });
  await expect.poll(async () => (await centrePixel()).slice(0, 3).some((v) => v > 20)).toBe(true);
  const before = await frameChecksum();

  await program.getByRole('button', { name: 'Play timeline' }).click();
  await page.waitForTimeout(1500);
  await program.getByRole('button', { name: 'Pause timeline' }).click();

  // ~45 frames at 30 fps; allow for start-up latency.
  const timecode = await program.getByTestId('program-timecode').textContent();
  const frames =
    Number((timecode ?? '').split(':').at(-1)) + 30 * Number((timecode ?? '').split(':').at(-2));
  expect(frames).toBeGreaterThan(30);
  expect(frames).toBeLessThan(60);
  expect(await frameChecksum()).not.toBe(before); // the picture moved (and crossed the cut)
  // Every element stayed within 80 ms of the master clock.
  const drift = Number(await canvas.getAttribute('data-max-drift-ms'));
  expect(drift).toBeLessThan(80);
  // The timeline playhead followed playback.
  await expect(timeline.getByTestId('timeline-timecode')).toHaveText(timecode ?? '');

  await app.close();
});
