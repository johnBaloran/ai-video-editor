import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  launchApp,
  makeCard,
  makeReel,
  makeRotatedClip,
  makeSticker,
  probeStreams,
  gridOfFrame,
  makeTempDir,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
  waitForBackgroundTasks,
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
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  await expect(clips).toHaveCount(2);
  await expect(timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' })).toBeVisible();
  // The media browser now marks the clip as used (and the unused one isn't).
  await expect(
    page.getByRole('option', { name: 'DJI_0001.MP4' }).getByTestId('used-badge'),
  ).toBeVisible();
  await expect(
    page.getByRole('option', { name: 'ambience.wav' }).getByTestId('used-badge'),
  ).toHaveCount(0);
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
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  // Each drop is an edit saved by the main process: wait for it before the next action.
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(2);
  // Add a sound-only clip on A2 and split the picture at 1 s, so playback crosses a cut.
  await page
    .getByRole('option', { name: 'ambience.wav' })
    .dragTo(timeline.getByTestId('lane-A2'), { targetPosition: { x: 4, y: 20 } });
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(3);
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

test('keyboard editing: marks → overwrite/insert → edit points → blade → inspector → nudge → ripple delete', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Keys'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  // Source viewer: mark frames 10–30 of the 29.97 clip with I and O.
  await page.getByRole('option', { name: 'DJI_0001.MP4' }).dblclick();
  const source = page.getByTestId('source-viewer');
  await expect
    .poll(() => source.locator('video').evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThanOrEqual(2);
  const sourceTimecode = page.getByTestId('viewer-timecode');
  await sourceTimecode.click(); // focus the page without toggling playback
  await page.keyboard.press('Shift+ArrowRight');
  await expect(sourceTimecode).toHaveText('00:00:00;10');
  await page.keyboard.press('i');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(sourceTimecode).toHaveText('00:00:01;00'); // frame 30 in drop-frame
  await page.keyboard.press('o');
  await expect(source.getByRole('button', { name: 'Mark in' })).toHaveText('In 00:00:00;10');
  await expect(source.getByTestId('source-marks')).toBeVisible();

  // Timeline focused: "." overwrites the marked 21 frames at the playhead (0), "," inserts more.
  const timeline = page.getByTestId('timeline');
  const videoClips = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await timeline.getByTestId('lane-V2').click({ position: { x: 400, y: 10 } });
  await page.keyboard.press('.');
  await expect(videoClips).toHaveCount(1);
  await expect(videoClips.first()).toHaveCSS('width', '42px'); // 21 frames × 2 px
  const timecode = timeline.getByTestId('timeline-timecode');
  await expect(timecode).toHaveText('00:00:00:21'); // playhead moved to the end of the edit
  await page.keyboard.press(',');
  await expect(videoClips).toHaveCount(2);

  // Edit points: Home, then ↓ jumps to the cut at 21; step 5 and blade (⌘K) splits there.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(timecode).toHaveText('00:00:00:21');
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.press('Meta+k');
  await expect(videoClips).toHaveCount(3);

  // Selecting a clip shows it in the Inspector.
  await videoClips.first().click();
  const inspector = page.getByTestId('clip-inspector');
  await expect(inspector).toContainText('Duration00:00:00:21');
  await expect(inspector).toContainText('Source in00:00:00;10');
  await expect(inspector).toContainText('Linked withA1');

  // Nudge one frame right (⌥→; it overwrites the next clip's first frame), then ripple delete it
  // (⇧Delete): the next clip closes up to frame 1, where the deleted clip began.
  await page.keyboard.press('Alt+ArrowRight');
  await expect(videoClips.first()).toHaveCSS('left', '2px');
  await page.keyboard.press('Shift+Delete');
  await expect(videoClips).toHaveCount(2);
  await expect(videoClips.first()).toHaveCSS('left', '2px');

  // ⌘A selects every clip; Esc clears.
  await page.keyboard.press('Meta+a');
  await expect(timeline.locator('[data-testid="timeline-clip"][aria-pressed="true"]')).toHaveCount(
    4,
  );
  await page.keyboard.press('Escape');
  await expect(timeline.locator('[data-testid="timeline-clip"][aria-pressed="true"]')).toHaveCount(
    0,
  );

  await app.close();
});

test('sequences: create a 9:16 sequence, switch between sequences, change settings, undo', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Reels'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  const summary = page.getByTestId('sequence-summary');
  await expect(summary).toHaveText('Sequence 1 · 1920×1080 · 30 fps');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(2);

  // New 9:16 sequence at 29.97: the timeline switches to it, empty.
  await timeline.getByRole('button', { name: 'New sequence' }).click();
  const dialog = page.getByRole('dialog', { name: 'New sequence' });
  await dialog.getByLabel('Name').fill('Reel');
  await dialog.getByLabel('Format').selectOption({ label: '9:16 vertical — 1080×1920' });
  await dialog.getByLabel('Frame rate').selectOption('29.97');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(summary).toHaveText('Reel · 1080×1920 · 29.97 fps');
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(0);
  await expect(timeline.getByRole('combobox', { name: 'Sequence' })).toHaveValue(/.+/);

  // Switch back: the first sequence still has its clips.
  await timeline.getByRole('combobox', { name: 'Sequence' }).selectOption({ label: 'Sequence 1' });
  await expect(summary).toHaveText('Sequence 1 · 1920×1080 · 30 fps');
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(2);

  // Its frame rate is locked (it has clips); its name and size can change, undoably.
  await timeline.getByRole('button', { name: 'Sequence settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Sequence settings' });
  await expect(settings.getByLabel('Frame rate')).toBeDisabled();
  await settings.getByLabel('Name').fill('Main');
  await settings.getByLabel('Format').selectOption({ label: '1:1 square — 1080×1080' });
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(summary).toHaveText('Main · 1080×1080 · 30 fps');
  await sendMenuAction(app, 'edit.undo');
  await expect(summary).toHaveText('Sequence 1 · 1920×1080 · 30 fps');

  // Undoing the creation removes "Reel".
  await sendMenuAction(app, 'edit.undo');
  await expect(timeline.getByRole('combobox', { name: 'Sequence' }).locator('option')).toHaveCount(
    1,
  );

  await app.close();
});

test('markers: add with M / ⇧M, note and colour in the Inspector, jump, drag, undo, delete', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Marks'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(2);
  const markers = timeline.getByTestId('timeline-marker');
  const timecode = timeline.getByTestId('timeline-timecode');

  // M: a point marker at the playhead (frame 10), selected in the Inspector.
  await timeline.getByTestId('lane-V2').click({ position: { x: 400, y: 10 } });
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('m');
  await expect(markers).toHaveCount(1);
  const inspector = page.getByTestId('marker-inspector');
  await expect(inspector).toContainText('Start00:00:00:10');
  await inspector.getByLabel('Marker note').fill('Drop here');
  await inspector.getByRole('radio', { name: 'Colour rose' }).click(); // blurs the note: saved
  await expect(
    timeline.getByRole('button', { name: 'Marker at 00:00:00:10: Drop here' }),
  ).toBeVisible();
  await expect(inspector.getByRole('radio', { name: 'Colour rose' })).toHaveAttribute(
    'aria-checked',
    'true',
  );

  // ⇧M with a clip selected: a range marker over the clip.
  await timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' }).click();
  await page.keyboard.press('Shift+M');
  await expect(markers).toHaveCount(2);
  await expect(page.getByTestId('marker-inspector')).toContainText('Range marker');

  // ⌥↓ / ⌥↑ jump between marker starts (0 and 10).
  await page.keyboard.press('Home');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(timecode).toHaveText('00:00:00:10');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(timecode).toHaveText('00:00:00:00');

  // Drag the point marker 20 px (10 frames) right; undo puts it back.
  const point = timeline.getByRole('button', { name: /Marker at 00:00:00:10/ });
  const box = await point.boundingBox();
  if (box === null) {
    throw new Error('Marker not laid out');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(
    timeline.getByRole('button', { name: 'Marker at 00:00:00:20: Drop here' }),
  ).toBeVisible();
  await sendMenuAction(app, 'edit.undo');
  await expect(
    timeline.getByRole('button', { name: 'Marker at 00:00:00:10: Drop here' }),
  ).toBeVisible();

  // Delete removes the selected marker.
  await timeline.getByRole('button', { name: 'Marker at 00:00:00:10: Drop here' }).click();
  await timeline.focus();
  await page.keyboard.press('Delete');
  await expect(markers).toHaveCount(1);

  await app.close();
});

test('transforms: landscape footage fills a 9:16 frame, reframed by dragging, undoable', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Vertical'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await timeline.getByRole('button', { name: 'New sequence' }).click();
  const dialog = page.getByRole('dialog', { name: 'New sequence' });
  await dialog.getByLabel('Name').fill('Reel');
  await dialog.getByLabel('Format').selectOption({ label: '9:16 vertical — 1080×1920' });
  await dialog.getByRole('button', { name: 'Create' }).click();
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const clip = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(clip).toBeVisible();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();

  // Brightest pixel in a row near the top of the 9:16 frame: black bars when the 16:9 clip is
  // fitted, picture once it fills the frame.
  const canvas = page.getByTestId('program-canvas');
  const topOfFrame = (): Promise<number> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const boxWidth = Math.min(element.width, (element.height * 9) / 16);
      const boxHeight = (boxWidth * 16) / 9;
      const y = Math.round((element.height - boxHeight) / 2 + boxHeight * 0.08);
      // Inset from the frame's edges, which blend into the grey panel around it.
      const left = Math.round((element.width - boxWidth) / 2) + 4;
      const data = element
        .getContext('2d')
        ?.getImageData(left, y, Math.round(boxWidth) - 8, 1).data;
      let brightest = 0;
      for (let index = 0; index < (data?.length ?? 0); index += 4) {
        brightest = Math.max(
          brightest,
          data?.[index] ?? 0,
          data?.[index + 1] ?? 0,
          data?.[index + 2] ?? 0,
        );
      }
      return brightest;
    });
  await expect.poll(topOfFrame).toBeLessThan(10);

  await clip.click();
  const inspector = page.getByTestId('clip-inspector');
  await inspector.getByRole('button', { name: 'Fill frame' }).click();
  await expect.poll(topOfFrame).toBeGreaterThan(30);
  await expect(inspector.getByRole('slider', { name: 'Scale', exact: true })).toHaveValue('3.16');

  // Drag the picture to the right in the viewer: one undoable reposition.
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error('not laid out');
  }
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(inspector.getByRole('slider', { name: 'X', exact: true })).not.toHaveValue('0');
  await sendMenuAction(app, 'edit.undo');
  await expect(inspector.getByRole('slider', { name: 'X', exact: true })).toHaveValue('0');
  await sendMenuAction(app, 'edit.undo');
  await expect.poll(topOfFrame).toBeLessThan(10);
  await app.close();
});

test('colour: grade a clip live, undo it; a rotated clip keeps its orientation when graded', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const phone = join(makeTempDir('ave-e2e-phone-'), 'PHONE_0001.MP4');
  makeRotatedClip(phone);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Grade'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  await stubOpenDialog(app, [phone]);
  await sendMenuAction(app, 'media.importFiles');
  await expect(page.getByRole('status').filter({ hasText: 'Imported 1 item' })).toBeVisible();

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const clip = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(clip).toBeVisible();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();

  const canvas = page.getByTestId('program-canvas');
  /** A coarse grid of the frame's RGB values (sampled in the page, so polling stays cheap). */
  const pixels = (): Promise<number[]> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data;
      const out: number[] = [];
      for (let y = 0; y < element.height; y += 8) {
        for (let x = 0; x < element.width; x += 8) {
          const index = (y * element.width + x) * 4;
          out.push(data?.[index] ?? 0, data?.[index + 1] ?? 0, data?.[index + 2] ?? 0);
        }
      }
      return out;
    });
  /** Red minus blue over the frame: goes up when the picture is warmed. */
  const warmth = async (): Promise<number> => {
    const values = await pixels();
    let sum = 0;
    for (let index = 0; index < values.length; index += 3) {
      sum += (values[index] ?? 0) - (values[index + 2] ?? 0);
    }
    return sum / (values.length / 3);
  };
  const meanDifference = (a: number[], b: number[]): number =>
    a.reduce((sum, v, index) => sum + Math.abs(v - (b[index] ?? 0)), 0) / a.length;
  // Wait for the first frame (the frame area is black until the video has decoded).
  await expect
    .poll(async () => (await pixels()).reduce((max, v) => Math.max(max, v), 0))
    .toBeGreaterThan(100);
  const before = await warmth();

  await clip.click();
  const inspector = page.getByTestId('clip-inspector');
  const colour = inspector.getByRole('region', { name: 'Colour' });
  await colour.getByRole('slider', { name: 'Temperature' }).fill('80');
  await colour.getByRole('slider', { name: 'Temperature' }).blur();
  await expect.poll(warmth).toBeGreaterThan(before + 6);
  await expect(colour.getByRole('button', { name: 'Reset', exact: true })).toBeEnabled();
  await sendMenuAction(app, 'edit.undo');
  await expect.poll(async () => Math.abs((await warmth()) - before)).toBeLessThan(1);

  // A 90°-rotated phone clip: a barely-there grade must leave the picture where it was (a
  // rotation lost on the GPU path would change nearly every pixel).

  // A starting look, saved as a preset, then reapplied from the menu after a reset.
  const temperature = colour.getByRole('slider', { name: 'Temperature' });
  await colour.getByRole('combobox', { name: 'Look' }).selectOption({ label: 'Warm cinematic' });
  await expect(temperature).toHaveValue('10');
  await expect.poll(warmth).toBeGreaterThan(before + 0.5);
  await colour.getByRole('button', { name: 'Save as preset…' }).click();
  await colour.getByLabel('Preset name').fill('Forest walk');
  await colour.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved the grade as “Forest walk”.')).toBeVisible();
  await colour.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(temperature).toHaveValue('0');
  await colour.getByRole('combobox', { name: 'Look' }).selectOption({ label: 'Forest walk' });
  await expect(temperature).toHaveValue('10');
  await colour.getByText('Manage presets').click();
  await colour.getByRole('button', { name: 'Delete preset Forest walk' }).click();
  await expect(colour.getByRole('option', { name: 'Forest walk' })).toHaveCount(0);

  await inspector.getByRole('button', { name: 'Delete', exact: true }).click(); // the first clip goes
  await page
    .getByRole('option', { name: 'PHONE_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const rotated = timeline.getByRole('button', { name: 'Video clip PHONE_0001.MP4' });
  await expect(rotated).toBeVisible();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();
  await expect
    .poll(async () => (await pixels()).reduce((max, v) => Math.max(max, v), 0))
    .toBeGreaterThan(100);
  await page.waitForTimeout(500);
  const ungraded = await pixels();
  await rotated.click();
  await colour.getByRole('slider', { name: 'Saturation' }).fill('2');
  await colour.getByRole('slider', { name: 'Saturation' }).blur();
  await expect(colour.getByRole('button', { name: 'Reset', exact: true })).toBeEnabled();
  await page.waitForTimeout(500);
  expect(meanDifference(await pixels(), ungraded)).toBeLessThan(3);
  await app.close();
});

test('compositing: tracks stack with opacity; before/after splits the graded frame', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const phone = join(makeTempDir('ave-e2e-phone-'), 'PHONE_0001.MP4');
  makeRotatedClip(phone);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Layers'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [join(card, 'DJI_0001.MP4'), phone]);
  await sendMenuAction(app, 'media.importFiles');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const landscape = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(landscape).toBeVisible();
  await page
    .getByRole('option', { name: 'PHONE_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V2'), { targetPosition: { x: 4, y: 20 } });
  const vertical = timeline.getByRole('button', { name: 'Video clip PHONE_0001.MP4' });
  await expect(vertical).toBeVisible();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();

  const canvas = page.getByTestId('program-canvas');
  /** Mean RGB over a region of the 16:9 frame, given as fractions of its width and height. */
  const region = (x0: number, x1: number, y0 = 0.1, y1 = 0.9): Promise<number[]> =>
    canvas.evaluate(
      (element: HTMLCanvasElement, [a, b, c, d]: number[]) => {
        const boxWidth = Math.min(element.width, (element.height * 16) / 9);
        const boxHeight = (boxWidth * 9) / 16;
        const left = (element.width - boxWidth) / 2;
        const top = (element.height - boxHeight) / 2;
        const x = Math.round(left + boxWidth * (a ?? 0));
        const y = Math.round(top + boxHeight * (c ?? 0));
        const w = Math.max(1, Math.round(boxWidth * ((b ?? 0) - (a ?? 0))));
        const h = Math.max(1, Math.round(boxHeight * ((d ?? 0) - (c ?? 0))));
        const data = element.getContext('2d')?.getImageData(x, y, w, h).data;
        const sum = [0, 0, 0];
        let n = 0;
        for (let index = 0; index < (data?.length ?? 0); index += 16) {
          sum[0] = (sum[0] ?? 0) + (data?.[index] ?? 0);
          sum[1] = (sum[1] ?? 0) + (data?.[index + 1] ?? 0);
          sum[2] = (sum[2] ?? 0) + (data?.[index + 2] ?? 0);
          n++;
        }
        return sum.map((v) => v / Math.max(1, n));
      },
      [x0, x1, y0, y1],
    );
  const brightness = async (x0: number, x1: number): Promise<number> =>
    (await region(x0, x1)).reduce((a, b) => a + b, 0) / 3;
  // The vertical clip on V2 covers only the middle; V1's picture shows at the sides.
  await expect.poll(() => brightness(0.02, 0.15), { timeout: 15_000 }).toBeGreaterThan(40);

  // Fade V2 out completely: the middle now shows V1 too.
  const middleBefore = await region(0.45, 0.55);
  await vertical.click();
  const inspector = page.getByTestId('clip-inspector');
  await inspector.getByRole('slider', { name: 'Opacity' }).fill('0');
  await inspector.getByRole('slider', { name: 'Opacity' }).blur();
  await expect
    .poll(async () => {
      const now = await region(0.45, 0.55);
      return now.reduce((sum, v, i) => sum + Math.abs(v - (middleBefore[i] ?? 0)), 0);
    })
    .toBeGreaterThan(10);
  await sendMenuAction(app, 'edit.undo');

  // Before/after on a warm grade: with V2 faded out, measure V1 ungraded, then graded.
  await vertical.click();
  await inspector.getByRole('slider', { name: 'Opacity' }).fill('0');
  await inspector.getByRole('slider', { name: 'Opacity' }).blur();
  const warmth = async (x0: number, x1: number): Promise<number> => {
    const [r, , b] = await region(x0, x1);
    return (r ?? 0) - (b ?? 0);
  };
  // Measured on the right half: blue, magenta and cyan bars, where warming shows (the left
  // half's red and yellow are already at full red with no blue).
  await page.waitForTimeout(500);
  const ungraded = await warmth(0.55, 0.85);
  await landscape.click();
  const colour = inspector.getByRole('region', { name: 'Colour' });
  await colour.getByRole('slider', { name: 'Temperature' }).fill('100');
  await colour.getByRole('slider', { name: 'Temperature' }).blur();
  await expect.poll(() => warmth(0.55, 0.85)).toBeGreaterThan(ungraded + 6);
  const graded = await warmth(0.55, 0.85);

  const compare = page.getByRole('button', { name: 'Before/after' });
  await compare.click();
  await expect(compare).toHaveAttribute('aria-pressed', 'true');
  // Drag the divider to 90% of the frame: everything left of it is "before" (ungraded).
  const box = await canvas.boundingBox();
  if (box === null) {
    throw new Error('not laid out');
  }
  const frameWidth = Math.min(box.width, (box.height * 16) / 9);
  const frameLeft = box.x + (box.width - frameWidth) / 2;
  await page.mouse.move(frameLeft + frameWidth * 0.5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(frameLeft + frameWidth * 0.9, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => warmth(0.55, 0.85)).toBeLessThan(ungraded + 2);
  await compare.click();
  await expect.poll(() => warmth(0.55, 0.85)).toBeGreaterThan(graded - 2);
  await app.close();
});

test('still images: a transparent PNG placed over video for 5 seconds', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const sticker = join(makeTempDir('ave-e2e-still-'), 'sticker.png');
  makeSticker(sticker);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Stills'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [join(card, 'DJI_0001.MP4'), sticker]);
  await sendMenuAction(app, 'media.importFiles');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  const tile = page.getByRole('option', { name: 'sticker.png' });
  await expect(tile).toContainText('STILL');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  await expect(timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' })).toBeVisible();
  await tile.dragTo(timeline.getByTestId('lane-V2'), { targetPosition: { x: 4, y: 20 } });
  const still = timeline.getByRole('button', { name: 'Video clip sticker.png' });
  await expect(still).toBeVisible();
  // A still has no sound, and is held for 5 seconds.
  await expect(timeline.getByRole('button', { name: 'Audio clip sticker.png' })).toHaveCount(0);
  await still.click();
  await expect(page.getByTestId('clip-inspector')).toContainText('00:00:05:00');

  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();
  const canvas = page.getByTestId('program-canvas');
  /** Mean RGB over the left or right half of the 16:9 frame (inset from the edges). */
  const half = (side: 'left' | 'right'): Promise<number[]> =>
    canvas.evaluate((element: HTMLCanvasElement, which: string) => {
      const boxWidth = Math.min(element.width, (element.height * 16) / 9);
      const boxHeight = (boxWidth * 9) / 16;
      const left = (element.width - boxWidth) / 2 + (which === 'left' ? 0.05 : 0.55) * boxWidth;
      const top = (element.height - boxHeight) / 2 + 0.1 * boxHeight;
      const data = element
        .getContext('2d')
        ?.getImageData(
          Math.round(left),
          Math.round(top),
          Math.round(boxWidth * 0.4),
          Math.round(boxHeight * 0.8),
        ).data;
      const sum = [0, 0, 0];
      let n = 0;
      for (let index = 0; index < (data?.length ?? 0); index += 16) {
        sum[0] = (sum[0] ?? 0) + (data?.[index] ?? 0);
        sum[1] = (sum[1] ?? 0) + (data?.[index + 1] ?? 0);
        sum[2] = (sum[2] ?? 0) + (data?.[index + 2] ?? 0);
        n++;
      }
      return sum.map((v) => Math.round(v / Math.max(1, n)));
    }, side);
  // Left: the sticker's solid red covers the video.
  await expect
    .poll(
      async () => {
        const [r, g, b] = await half('left');
        return (r ?? 0) > 230 && (g ?? 0) < 20 && (b ?? 0) < 20;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  // Right: transparent, so the video's colour bars show through (not red, not black).
  const [r, g, b] = await half('right');
  expect((g ?? 0) + (b ?? 0)).toBeGreaterThan(100);
  expect(r).toBeLessThan(230);
  await app.close();
});

test('transitions: dip to white on a cut, carried to the linked sound, undoable', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Transitions'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(2);
  // Split at 1 s: two butted halves with footage either side of the cut (handles).
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 61, y: 10 } });
  await expect(timeline.getByTestId('timeline-timecode')).toHaveText('00:00:01:00');
  await timeline.getByRole('button', { name: 'Split at playhead' }).click();
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(4);

  // The first half has nothing before it, so it can't take a transition.
  const halves = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await halves.first().click();
  const inspector = page.getByTestId('clip-inspector');
  const section = inspector.getByRole('region', { name: 'Transition' });
  await expect(section).toContainText('Butt another clip right before this one');

  await halves.nth(1).click();
  await section.getByRole('combobox', { name: 'Transition style' }).selectOption('dipWhite');
  await section.getByLabel('Transition length in frames').fill('30');
  await section.getByLabel('Transition length in frames').press('Enter');
  // One marker on the picture cut, one on the sound (a matching crossfade).
  await expect(timeline.getByTestId('transition-marker')).toHaveCount(2);
  await expect(timeline.getByTestId('transition-marker').first()).toHaveAttribute(
    'title',
    /30 frames/,
  );

  // At the cut the picture is almost entirely white.
  await page.getByRole('tab', { name: 'Timeline' }).click();
  const canvas = page.getByTestId('program-canvas');
  const brightness = (): Promise<number> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const boxWidth = Math.min(element.width, (element.height * 16) / 9);
      const boxHeight = (boxWidth * 9) / 16;
      const data = element
        .getContext('2d')
        ?.getImageData(
          Math.round((element.width - boxWidth) / 2 + boxWidth * 0.1),
          Math.round((element.height - boxHeight) / 2 + boxHeight * 0.1),
          Math.round(boxWidth * 0.8),
          Math.round(boxHeight * 0.8),
        ).data;
      let sum = 0;
      let n = 0;
      for (let index = 0; index < (data?.length ?? 0); index += 16) {
        sum += ((data?.[index] ?? 0) + (data?.[index + 1] ?? 0) + (data?.[index + 2] ?? 0)) / 3;
        n++;
      }
      return sum / Math.max(1, n);
    });
  await expect.poll(brightness, { timeout: 15_000 }).toBeGreaterThan(235);

  // Undo takes both transitions away (one edit), and the cut is a plain cut again.
  await sendMenuAction(app, 'edit.undo');
  await sendMenuAction(app, 'edit.undo');
  await expect(timeline.getByTestId('transition-marker')).toHaveCount(0);
  await expect.poll(brightness).toBeLessThan(200);
  await app.close();
});

test('speed: 200% halves a clip and its sound, ramps keep the length, and it plays', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Speed'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const video = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(video).toBeVisible();
  await video.click();
  const inspector = page.getByTestId('clip-inspector');
  await expect(inspector).toContainText('00:00:03:00');

  const speed = inspector.getByRole('region', { name: 'Speed' });
  await speed.getByLabel('Speed percent').fill('200');
  await speed.getByLabel('Speed percent').press('Enter');
  await expect(speed.getByTestId('speed-summary')).toHaveText('Constant 200%');
  // Same footage in half the time; the linked sound follows.
  await expect(inspector).toContainText('00:00:01:15');
  const audio = timeline.getByRole('button', { name: 'Audio clip DJI_0001.MP4' });
  const [videoBox, audioBox] = await Promise.all([video.boundingBox(), audio.boundingBox()]);
  expect(Math.abs((videoBox?.width ?? 0) - (audioBox?.width ?? 1))).toBeLessThan(2);

  // It plays through to its new end.
  await page.getByRole('tab', { name: 'Timeline' }).click();
  const program = page.getByTestId('program-viewer');
  await program.getByRole('button', { name: 'Go to start' }).click();
  await program.getByRole('button', { name: 'Play timeline' }).click();
  await expect(program.getByRole('button', { name: 'Play timeline' })).toBeVisible({
    timeout: 5_000,
  });
  await expect(program.getByTestId('program-timecode')).toHaveText('00:00:01:14');

  // A ramp keeps the length; Normal puts the footage back at 1× (3 s).
  await speed.getByRole('button', { name: 'Ramp down' }).click();
  await expect(speed.getByTestId('speed-summary')).toHaveText('Ramp 200% → 50%');
  await expect(inspector).toContainText('00:00:01:15');
  await speed.getByRole('button', { name: 'Normal' }).click();
  await expect(speed.getByTestId('speed-summary')).toHaveText('Normal (100%)');
  await sendMenuAction(app, 'edit.undo');
  await sendMenuAction(app, 'edit.undo');
  await expect(speed.getByTestId('speed-summary')).toHaveText('Constant 200%');
  await app.close();
});

test('effects: a flash at the clip start washes the picture white, then removes cleanly', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Effects'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const video = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(video).toBeVisible();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();
  const canvas = page.getByTestId('program-canvas');
  const brightness = (): Promise<number> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element
        .getContext('2d')
        ?.getImageData(
          Math.round(element.width * 0.3),
          Math.round(element.height * 0.3),
          Math.round(element.width * 0.4),
          Math.round(element.height * 0.4),
        ).data;
      let sum = 0;
      let n = 0;
      for (let index = 0; index < (data?.length ?? 0); index += 16) {
        sum += ((data?.[index] ?? 0) + (data?.[index + 1] ?? 0) + (data?.[index + 2] ?? 0)) / 3;
        n++;
      }
      return sum / Math.max(1, n);
    });
  await expect.poll(brightness, { timeout: 15_000 }).toBeGreaterThan(50);
  const plain = await brightness();

  await video.click();
  const effects = page.getByTestId('clip-inspector').getByRole('region', { name: 'Effects' });
  await effects.getByRole('button', { name: '+ Flash' }).click();
  await expect(effects.getByRole('list', { name: 'Clip effects' })).toContainText('Flash');
  await expect.poll(brightness).toBeGreaterThan(Math.min(240, plain + 60));
  await effects.getByRole('button', { name: 'Remove Flash' }).click();
  await expect.poll(async () => Math.abs((await brightness()) - plain)).toBeLessThan(3);
  await app.close();
});

test('sound: level, noise reduction and the master meter while playing', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Sound'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const audio = timeline.getByRole('button', { name: 'Audio clip DJI_0001.MP4' });
  await expect(audio).toBeVisible();
  await audio.click();
  const sound = page.getByTestId('clip-inspector').getByRole('region', { name: 'Sound' });
  // Pictures get Effects; sound clips get Sound.
  await expect(
    page.getByTestId('clip-inspector').getByRole('region', { name: 'Effects' }),
  ).toHaveCount(0);

  await sound.getByRole('slider', { name: 'Level' }).fill('-6');
  await sound.getByRole('slider', { name: 'Level' }).blur();
  await expect(sound).toContainText('-6 dB');
  await sound.getByRole('checkbox').check();
  await expect(sound).toContainText('preparing');
  await expect(sound).not.toContainText('preparing', { timeout: 30_000 });

  // Playing: the meter shows the mix (a 440 Hz test tone, well above the floor).
  await page.getByRole('tab', { name: 'Timeline' }).click();
  const program = page.getByTestId('program-viewer');
  await program.getByRole('button', { name: 'Go to start' }).click();
  await program.getByRole('button', { name: 'Play timeline' }).click();
  const meter = program.getByLabel('Master level');
  await expect
    .poll(async () => {
      const text = await meter.innerText();
      const match = /(-?\d+\.\d) dB/.exec(text);
      return match === null ? -Infinity : Number(match[1]);
    })
    .toBeGreaterThan(-40);
  await program.getByRole('button', { name: 'Pause timeline' }).click();

  await sendMenuAction(app, 'edit.undo');
  await sendMenuAction(app, 'edit.undo');
  await expect(sound).toContainText('0 dB');
  await expect(sound.getByRole('checkbox')).not.toBeChecked();
  await app.close();
});

test('colour tools: HSL, curves and wheels each change the picture, undoably', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1200 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Tools'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const video = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(video).toBeVisible();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();
  const canvas = page.getByTestId('program-canvas');
  /** Mean RGB over a band of the 16:9 frame (x from–to as fractions). */
  const region = (x0: number, x1: number): Promise<number[]> =>
    canvas.evaluate(
      (element: HTMLCanvasElement, [a, b]: number[]) => {
        const boxWidth = Math.min(element.width, (element.height * 16) / 9);
        const boxHeight = (boxWidth * 9) / 16;
        const left = (element.width - boxWidth) / 2;
        const top = (element.height - boxHeight) / 2;
        const data = element
          .getContext('2d')
          ?.getImageData(
            Math.round(left + boxWidth * (a ?? 0)),
            Math.round(top + boxHeight * 0.6),
            Math.max(1, Math.round(boxWidth * ((b ?? 0) - (a ?? 0)))),
            Math.round(boxHeight * 0.2),
          ).data;
        const sum = [0, 0, 0];
        let n = 0;
        for (let index = 0; index < (data?.length ?? 0); index += 16) {
          sum[0] = (sum[0] ?? 0) + (data?.[index] ?? 0);
          sum[1] = (sum[1] ?? 0) + (data?.[index + 1] ?? 0);
          sum[2] = (sum[2] ?? 0) + (data?.[index + 2] ?? 0);
          n++;
        }
        return sum.map((v) => v / Math.max(1, n));
      },
      [x0, x1],
    );
  const chroma = async (x0: number, x1: number): Promise<number> => {
    const values = await region(x0, x1);
    return Math.max(...values) - Math.min(...values);
  };
  await expect.poll(() => chroma(0.02, 0.12), { timeout: 15_000 }).toBeGreaterThan(100);
  const redBar = await chroma(0.02, 0.12);

  await video.click();
  const colour = page.getByTestId('clip-inspector').getByRole('region', { name: 'Colour' });
  // HSL: take the saturation out of the reds.
  await colour.getByText('HSL').click();
  await colour.getByRole('radio', { name: 'red' }).click();
  await colour.getByRole('slider', { name: 'red saturation' }).fill('-100');
  await colour.getByRole('slider', { name: 'red saturation' }).blur();
  await expect.poll(() => chroma(0.02, 0.12)).toBeLessThan(redBar / 2);
  await sendMenuAction(app, 'edit.undo');
  await expect.poll(() => chroma(0.02, 0.12)).toBeGreaterThan(redBar - 5);

  // Curves: add a point in the middle of the master curve and drag it up — brighter.
  const brightness = async (): Promise<number> =>
    (await region(0.05, 0.95)).reduce((sum, v) => sum + v, 0) / 3;
  const before = await brightness();
  await colour.getByText('Curves').click();
  const curve = colour.getByLabel('master curve');
  const box = await curve.boundingBox();
  if (box === null) {
    throw new Error('not laid out');
  }
  // Press on the middle of the curve and drag up: a new point, lifting the midtones.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.25, { steps: 6 });
  await page.mouse.up();
  await expect(colour.locator('circle')).toHaveCount(3);
  await expect.poll(brightness).toBeGreaterThan(before + 4); // the bars are mostly full-on/off channels; midtones move

  // Wheels: drag gain towards blue — the picture turns bluer.
  const blueness = async (): Promise<number> => {
    const [r, , b] = await region(0.05, 0.95);
    return (b ?? 0) - (r ?? 0);
  };
  const cool = await blueness();
  await colour.getByText('Colour wheels').click();
  const gain = colour.getByRole('slider', { name: 'Gain wheel' });
  const pad = await gain.boundingBox();
  if (pad === null) {
    throw new Error('no wheel');
  }
  // 240° (blue) is down-left of centre.
  const cx = pad.x + pad.width / 2;
  const cy = pad.y + pad.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - pad.width * 0.22, cy + pad.height * 0.38, { steps: 5 });
  await page.mouse.up();
  await expect.poll(blueness).toBeGreaterThan(cool + 5);
  await app.close();
});

test('LUTs: import a .cube into the project and apply it to a clip at a strength', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const cube = join(makeTempDir('ave-e2e-lut-'), 'Swap RB.cube');
  const rows: string[] = [];
  for (const b of [0, 1]) {
    for (const g of [0, 1]) {
      for (const r of [0, 1]) {
        rows.push(`${String(b)} ${String(g)} ${String(r)}`); // red and blue swapped
      }
    }
  }
  writeFileSync(cube, ['LUT_3D_SIZE 2', ...rows].join('\n'));
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1200 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Luts'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const video = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(video).toBeVisible();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();
  const canvas = page.getByTestId('program-canvas');
  /** Mean RGB of the test pattern's first (red) bar. */
  const redBar = (): Promise<number[]> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const boxWidth = Math.min(element.width, (element.height * 16) / 9);
      const boxHeight = (boxWidth * 9) / 16;
      const left = (element.width - boxWidth) / 2;
      const top = (element.height - boxHeight) / 2;
      const data = element
        .getContext('2d')
        ?.getImageData(
          Math.round(left + boxWidth * 0.03),
          Math.round(top + boxHeight * 0.6),
          Math.round(boxWidth * 0.08),
          Math.round(boxHeight * 0.2),
        ).data;
      const sum = [0, 0, 0];
      let n = 0;
      for (let index = 0; index < (data?.length ?? 0); index += 16) {
        sum[0] = (sum[0] ?? 0) + (data?.[index] ?? 0);
        sum[1] = (sum[1] ?? 0) + (data?.[index + 1] ?? 0);
        sum[2] = (sum[2] ?? 0) + (data?.[index + 2] ?? 0);
        n++;
      }
      return sum.map((v) => v / Math.max(1, n));
    });
  await expect.poll(async () => (await redBar())[0] ?? 0, { timeout: 15_000 }).toBeGreaterThan(180);

  await video.click();
  const colour = page.getByTestId('clip-inspector').getByRole('region', { name: 'Colour' });
  await stubOpenDialog(app, [cube]);
  await colour.getByRole('button', { name: 'Import .cube…' }).click();
  await expect(page.getByText('Imported the LUT “Swap RB”.')).toBeVisible();
  await expect(colour.getByRole('combobox', { name: 'LUT' })).toHaveValue(/.+/);
  // The red bar is now blue.
  await expect
    .poll(async () => {
      const [r, , b] = await redBar();
      return (b ?? 0) - (r ?? 0);
    })
    .toBeGreaterThan(120);
  // Half strength: purple-ish, with red and blue close.
  const strength = colour.getByRole('slider', { name: 'LUT strength' });
  await strength.focus();
  for (let i = 0; i < 10; i++) {
    await strength.press('ArrowLeft');
  }
  await expect
    .poll(async () => {
      const [r, , b] = await redBar();
      return Math.abs((b ?? 0) - (r ?? 0));
    })
    .toBeLessThan(60);
  await app.close();
});

test('look match: a clip graded towards a reference shot, as one undoable edit', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const reel = join(makeTempDir('ave-e2e-reel-'), 'style-reel.mp4');
  makeReel(reel); // shots: red, test pattern, blue, white
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1200 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Match'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  await stubOpenDialog(app, [reel]);
  await sendMenuAction(app, 'media.importReference');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const video = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(video).toBeVisible();
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.getByTestId('program-viewer').getByRole('button', { name: 'Go to start' }).click();
  const canvas = page.getByTestId('program-canvas');
  const redness = (): Promise<number> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element
        .getContext('2d')
        ?.getImageData(
          Math.round(element.width * 0.3),
          Math.round(element.height * 0.3),
          Math.round(element.width * 0.4),
          Math.round(element.height * 0.4),
        ).data;
      let sum = 0;
      let n = 0;
      for (let index = 0; index < (data?.length ?? 0); index += 16) {
        sum += (data?.[index] ?? 0) - ((data?.[index + 1] ?? 0) + (data?.[index + 2] ?? 0)) / 2;
        n++;
      }
      return sum / Math.max(1, n);
    });
  await expect.poll(redness, { timeout: 15_000 }).not.toBe(0);
  const before = await redness();

  await video.click();
  const matcher = page
    .getByTestId('clip-inspector')
    .getByRole('combobox', { name: 'Match a reference' });
  await expect(matcher.locator('option', { hasText: 'Shot 1' })).toHaveCount(1, {
    timeout: 30_000,
  });
  await matcher.selectOption({ label: 'Shot 1' });
  await expect(page.getByText(/Matched the look of style-reel\.mp4, shot 1/)).toBeVisible();
  await expect.poll(redness).toBeGreaterThan(before + 8);
  await sendMenuAction(app, 'edit.undo');
  await expect.poll(async () => Math.abs((await redness()) - before)).toBeLessThan(2);
  await app.close();
});

test('roll and slip: move a cut or the footage, with a two-up view while dragging', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Roll'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(2);
  // Split at 1 s (2 px per frame): two halves butted at frame 30.
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 61, y: 10 } });
  await timeline.getByRole('button', { name: 'Split at playhead' }).click();
  await expect(timeline.getByTestId('timeline-clip')).toHaveCount(4);
  const halves = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  const inspector = page.getByTestId('clip-inspector');

  // ⇧-drag the cut 10 frames later: the two-up view shows while dragging.
  const handle = halves.first().getByLabel('Trim end');
  const box = await handle.boundingBox();
  if (box === null) {
    throw new Error('no edge');
  }
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2, { steps: 5 });
  await expect(page.getByTestId('two-up')).toBeVisible();
  await expect(page.getByTestId('two-up')).toContainText('Out');
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(page.getByTestId('two-up')).toHaveCount(0);
  await halves.first().click();
  await expect(inspector).toContainText('00:00:01:10'); // first half now ends at 1:10
  await halves.nth(1).click();
  await expect(inspector).toContainText('00:00:03:00'); // the end of the sequence didn't move

  // ] rolls the cut under the playhead one more frame (playhead follows).
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 81, y: 10 } });
  await expect(timeline.getByTestId('timeline-timecode')).toHaveText('00:00:01:10');
  await halves.first().click();
  await page.keyboard.press(']');
  await expect(timeline.getByTestId('timeline-timecode')).toHaveText('00:00:01:11');

  // ⌥-drag the second half: same place, different footage (its source in moves).
  await halves.nth(1).click();
  const sourceIn = inspector.locator('text=Source in').locator('..');
  const before = await sourceIn.innerText();
  const body = await halves.nth(1).boundingBox();
  if (body === null) {
    throw new Error('no clip');
  }
  await page.keyboard.down('Alt');
  await page.mouse.move(body.x + body.width / 2, body.y + body.height - 6);
  await page.mouse.down();
  await page.mouse.move(body.x + body.width / 2 - 16, body.y + body.height - 6, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect(sourceIn).not.toHaveText(before);
  await expect(inspector).toContainText('00:00:01:11'); // its start is unchanged
  await app.close();
});

test('export: a graded clip renders to a file that matches the preview', async () => {
  test.setTimeout(120_000);
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Export'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  const video = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await expect(video).toBeVisible();
  await video.click();
  const colour = page.getByTestId('clip-inspector').getByRole('region', { name: 'Colour' });
  await colour.getByRole('slider', { name: 'Temperature' }).fill('60');
  await colour.getByRole('slider', { name: 'Temperature' }).blur();
  await colour.getByRole('slider', { name: 'Contrast' }).fill('30');
  await colour.getByRole('slider', { name: 'Contrast' }).blur();

  // Export through the dialog (Match sequence), to a chosen file.
  const output = join(makeTempDir('ave-e2e-export-'), 'Graded.mp4');
  await stubSaveDialog(app, output);
  await timeline.getByRole('button', { name: 'Export…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await expect(dialog.getByRole('combobox', { name: 'Preset' })).toHaveValue('sequence');
  await expect(dialog.getByRole('note')).toHaveCount(0); // no upscale or letterbox warning
  await dialog.getByRole('button', { name: 'Export…' }).click();
  await expect(page.getByTestId('export-finished')).toBeVisible({ timeout: 90_000 });
  expect(existsSync(output)).toBe(true);
  expect(existsSync(output.replace('.mp4', '.partial.mp4'))).toBe(false);
  const probe = probeStreams(output);
  expect(probe).toContain('video');
  expect(probe).toContain('audio');

  // Parity: the exported frame at 1 s against the preview's frame at 1 s, on a coarse grid.
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 61, y: 10 } });
  await expect(timeline.getByTestId('timeline-timecode')).toHaveText('00:00:01:00');
  await page.waitForTimeout(800);
  const canvas = page.getByTestId('program-canvas');
  const preview = await canvas.evaluate((element: HTMLCanvasElement) => {
    const boxWidth = Math.min(element.width, (element.height * 16) / 9);
    const boxHeight = (boxWidth * 9) / 16;
    const left = (element.width - boxWidth) / 2;
    const top = (element.height - boxHeight) / 2;
    const data = element
      .getContext('2d')
      ?.getImageData(
        Math.round(left),
        Math.round(top),
        Math.round(boxWidth),
        Math.round(boxHeight),
      );
    const cells: number[] = [];
    if (data === undefined) {
      return cells;
    }
    for (let gy = 0; gy < 4; gy++) {
      for (let gx = 0; gx < 8; gx++) {
        const sum = [0, 0, 0];
        let n = 0;
        for (
          let y = Math.floor((gy * data.height) / 4);
          y < Math.floor(((gy + 1) * data.height) / 4);
          y += 3
        ) {
          for (
            let x = Math.floor((gx * data.width) / 8);
            x < Math.floor(((gx + 1) * data.width) / 8);
            x += 3
          ) {
            const at = (y * data.width + x) * 4;
            sum[0] = (sum[0] ?? 0) + (data.data[at] ?? 0);
            sum[1] = (sum[1] ?? 0) + (data.data[at + 1] ?? 0);
            sum[2] = (sum[2] ?? 0) + (data.data[at + 2] ?? 0);
            n++;
          }
        }
        cells.push(...sum.map((v) => v / Math.max(1, n)));
      }
    }
    return cells;
  });
  const exported = gridOfFrame(output, 30, 8, 4);
  const difference =
    preview.reduce((sum, v, i) => sum + Math.abs(v - (exported[i] ?? 0)), 0) / preview.length;
  expect(difference).toBeLessThan(8);
  await app.close();
});

test('text: add a title, style it, import captions, and export it as the preview shows it', async () => {
  test.setTimeout(120_000);
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const srt = join(makeTempDir('ave-e2e-srt-'), 'captions.srt');
  writeFileSync(
    srt,
    '1\n00:00:00,200 --> 00:00:01,000\nHello\n\n2\n00:00:01,000 --> 00:00:02,500\nAnd goodbye\n',
  );
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Titles'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await page
    .getByRole('option', { name: 'DJI_0001.MP4' })
    .dragTo(timeline.getByTestId('lane-V1'), { targetPosition: { x: 4, y: 20 } });
  await expect(timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' })).toBeVisible();

  // + Text at the playhead (start): a title on the top track, shown in the viewer.
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await timeline.getByRole('button', { name: '+ Text' }).click();
  await expect(timeline.getByTestId('timeline-text')).toHaveCount(1);
  const inspector = page.getByTestId('text-inspector');
  await inspector.getByLabel('Words').fill('Woods');
  await inspector.getByLabel('Words').blur();
  await expect(timeline.getByRole('button', { name: 'Text Woods' })).toBeVisible();
  await inspector
    .getByRole('combobox', { name: 'Text style' })
    .selectOption({ label: 'Bold reel' });
  await expect(inspector.getByRole('combobox', { name: 'Font' })).toHaveValue('Impact');
  // Save it as a style, switch to another, and bring it back from "Your styles".
  await inspector.getByRole('button', { name: 'Save style…' }).click();
  await inspector.getByLabel('Style name').fill('Woods titles');
  await inspector.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved the text style “Woods titles”.')).toBeVisible();
  await inspector.getByRole('combobox', { name: 'Text style' }).selectOption({ label: 'Minimal' });
  await expect(inspector.getByRole('combobox', { name: 'Font' })).toHaveValue('Avenir Next');
  await inspector
    .getByRole('combobox', { name: 'Text style' })
    .selectOption({ label: 'Woods titles' });
  await expect(inspector.getByRole('combobox', { name: 'Font' })).toHaveValue('Impact');
  // Past the fade-in, the title's white letters are in the middle of the frame.
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 61, y: 10 } });
  const canvas = page.getByTestId('program-canvas');
  const whiteInMiddle = (): Promise<number> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element
        .getContext('2d')
        ?.getImageData(
          Math.round(element.width * 0.35),
          Math.round(element.height * 0.4),
          Math.round(element.width * 0.3),
          Math.round(element.height * 0.2),
        ).data;
      let white = 0;
      for (let i = 0; i < (data?.length ?? 0); i += 4) {
        if ((data?.[i] ?? 0) > 240 && (data?.[i + 1] ?? 0) > 240 && (data?.[i + 2] ?? 0) > 240) {
          white++;
        }
      }
      return white;
    });
  await expect.poll(whiteInMiddle).toBeGreaterThan(200);

  // Captions from an .srt: two caption items on a free track.
  await stubOpenDialog(app, [srt]);
  await timeline.getByRole('button', { name: 'Captions…' }).click();
  await expect(page.getByText('Added 2 captions.')).toBeVisible();
  await expect(timeline.getByTestId('timeline-text')).toHaveCount(3);

  // Export: the title is in the exported frame where the preview drew it.
  const output = join(makeTempDir('ave-e2e-export-'), 'Titles.mp4');
  await stubSaveDialog(app, output);
  await timeline.getByRole('button', { name: 'Export…' }).click();
  await page
    .getByRole('dialog', { name: 'Export' })
    .getByRole('button', { name: 'Export…' })
    .click();
  await expect(page.getByTestId('export-finished')).toBeVisible({ timeout: 90_000 });
  const exported = gridOfFrame(output, 30, 16, 9);
  const preview = await canvas.evaluate((element: HTMLCanvasElement) => {
    const boxWidth = Math.min(element.width, (element.height * 16) / 9);
    const boxHeight = (boxWidth * 9) / 16;
    const data = element
      .getContext('2d')
      ?.getImageData(
        Math.round((element.width - boxWidth) / 2),
        Math.round((element.height - boxHeight) / 2),
        Math.round(boxWidth),
        Math.round(boxHeight),
      );
    const cells: number[] = [];
    if (data === undefined) {
      return cells;
    }
    for (let gy = 0; gy < 9; gy++) {
      for (let gx = 0; gx < 16; gx++) {
        const sum = [0, 0, 0];
        let n = 0;
        for (
          let y = Math.floor((gy * data.height) / 9);
          y < Math.floor(((gy + 1) * data.height) / 9);
          y += 2
        ) {
          for (
            let x = Math.floor((gx * data.width) / 16);
            x < Math.floor(((gx + 1) * data.width) / 16);
            x += 2
          ) {
            const at = (y * data.width + x) * 4;
            sum[0] = (sum[0] ?? 0) + (data.data[at] ?? 0);
            sum[1] = (sum[1] ?? 0) + (data.data[at + 1] ?? 0);
            sum[2] = (sum[2] ?? 0) + (data.data[at + 2] ?? 0);
            n++;
          }
        }
        cells.push(...sum.map((v) => v / Math.max(1, n)));
      }
    }
    return cells;
  });
  const difference =
    preview.reduce((sum, v, i) => sum + Math.abs(v - (exported[i] ?? 0)), 0) / preview.length;
  expect(difference).toBeLessThan(10);
  await app.close();
});

test('corner-pin text: drag corners at two moments to make keyframes', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Pin'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  const timeline = page.getByTestId('timeline');
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await timeline.getByRole('button', { name: '+ Text' }).click();
  const inspector = page.getByTestId('text-inspector');
  await inspector.getByLabel('Corner pin').check();
  await expect(inspector).toContainText('1 keyframe');

  const drag = async (name: string, dx: number, dy: number): Promise<void> => {
    const handle = page.getByRole('slider', { name });
    const box = await handle.boundingBox();
    if (box === null) {
      throw new Error('no handle');
    }
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 4 });
    await page.mouse.up();
  };
  // At the start: tilt the top right corner up (replaces the keyframe at frame 0).
  await drag('Top right corner', 20, -40);
  await expect(inspector).toContainText('1 keyframe');
  // Later: move the bottom left corner — a second keyframe, so the text moves between them.
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 121, y: 10 } });
  await drag('Bottom left corner', -30, 30);
  await expect(inspector).toContainText('2 keyframes');
  // The pinned text still draws (white letters near the middle of the frame).
  const canvas = page.getByTestId('program-canvas');
  const white = (): Promise<number> =>
    canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data;
      let count = 0;
      for (let i = 0; i < (data?.length ?? 0); i += 16) {
        if ((data?.[i] ?? 0) > 240 && (data?.[i + 1] ?? 0) > 240 && (data?.[i + 2] ?? 0) > 240) {
          count++;
        }
      }
      return count;
    });
  await expect.poll(white).toBeGreaterThan(100);
  await sendMenuAction(app, 'edit.undo');
  await expect(inspector).toContainText('1 keyframe');
  await app.close();
});
