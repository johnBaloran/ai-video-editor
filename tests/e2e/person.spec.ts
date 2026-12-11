import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import {
  dropMedia,
  gridOfFrame,
  launchApp,
  makeCard,
  makeRedBlock,
  makeTempDir,
  previewGrid,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
  waitForBackgroundTasks,
} from './helpers';

/** White pixels in the middle of the program canvas (where a centred title sits). */
function whiteInMiddle(page: Page): Promise<number> {
  return page.getByTestId('program-canvas').evaluate((element: HTMLCanvasElement) => {
    const data = element
      .getContext('2d')
      ?.getImageData(
        Math.round(element.width * 0.4),
        Math.round(element.height * 0.42),
        Math.round(element.width * 0.2),
        Math.round(element.height * 0.16),
      ).data;
    let white = 0;
    for (let i = 0; i < (data?.length ?? 0); i += 4) {
      if ((data?.[i] ?? 0) > 235 && (data?.[i + 1] ?? 0) > 235 && (data?.[i + 2] ?? 0) > 235) {
        white++;
      }
    }
    return white;
  });
}

test('text behind a person, and a white silhouette, from the clip’s person mask', async () => {
  test.setTimeout(120_000);
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  mkdirSync(card, { recursive: true });
  makeRedBlock(join(card, 'block.mp4'));
  // The red block stands in for a person (the app's test switch: red = person).
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'), { AVE_TEST_MASKS: 'red' });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  const projectDir = join(makeTempDir('ave-e2e-projects-'), 'Person');
  await stubSaveDialog(app, projectDir);
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 1 item');

  const timeline = page.getByTestId('timeline');
  await waitForBackgroundTasks(page);
  await dropMedia(page, 'block.mp4', 'lane-V1', { x: 4, y: 20 });
  const clip = timeline.getByRole('button', { name: 'Video clip block.mp4' });
  await expect(clip).toBeVisible();

  // A white title over the middle, past its fade-in.
  await timeline.getByRole('button', { name: '+ Text' }).click();
  const words = page.getByTestId('text-inspector').getByLabel('Words');
  await words.fill('WOODS');
  await words.blur();
  await page
    .getByTestId('text-inspector')
    .getByRole('combobox', { name: 'Text style' })
    .selectOption({ label: 'Bold reel' });
  await timeline.getByTestId('timeline-ruler').click({ position: { x: 61, y: 10 } });
  await expect.poll(() => whiteInMiddle(page)).toBeGreaterThan(200);

  // Find the person in the clip, then keep them in front: the title goes behind the block.
  await clip.click();
  const person = page.getByRole('region', { name: 'Person' });
  await person.getByRole('button', { name: 'Find the person' }).click();
  const front = person.getByRole('checkbox', { name: 'Person in front of text' });
  await expect(front).toBeVisible({ timeout: 30_000 });
  await front.check();
  await expect.poll(() => whiteInMiddle(page)).toBeLessThan(20);

  // Undo brings the title back in front; redo hides it again.
  await sendMenuAction(app, 'edit.undo');
  await expect.poll(() => whiteInMiddle(page)).toBeGreaterThan(200);
  await sendMenuAction(app, 'edit.redo');
  await expect.poll(() => whiteInMiddle(page)).toBeLessThan(20);

  // A white silhouette: the person (and the middle of the frame) turns white.
  await person.getByRole('combobox', { name: 'Person fill' }).selectOption({ label: 'White' });
  await expect.poll(() => whiteInMiddle(page)).toBeGreaterThan(2000);

  // Export: the person in front of the title, filled white, as the preview shows it.
  const output = join(makeTempDir('ave-e2e-export-'), 'Person.mp4');
  await stubSaveDialog(app, output);
  await timeline.getByRole('button', { name: 'Export…' }).click();
  await page
    .getByRole('dialog', { name: 'Export' })
    .getByRole('button', { name: 'Export…' })
    .click();
  await expect(page.getByTestId('export-finished')).toBeVisible({ timeout: 90_000 });
  const exported = gridOfFrame(output, 30, 16, 9);

  const preview = await previewGrid(page.getByTestId('program-canvas'), 16, 9);
  const difference =
    preview.reduce((sum, v, i) => sum + Math.abs(v - (exported[i] ?? 0)), 0) / preview.length;
  expect(difference).toBeLessThan(10);

  // File › Clear Export Cache frees the rendered chunks and mask videos (rebuilt on demand).
  expect(existsSync(join(projectDir, 'cache', 'render'))).toBe(true);
  expect(existsSync(join(projectDir, 'cache', 'export-masks'))).toBe(true);
  await sendMenuAction(app, 'file.clearExportCache');
  await expect(page.getByText(/Cleared the export cache/)).toBeVisible();
  expect(existsSync(join(projectDir, 'cache', 'render'))).toBe(false);
  expect(existsSync(join(projectDir, 'cache', 'export-masks'))).toBe(false);

  // A bad frame: hiding the mask there shows the title again.
  await person.getByRole('button', { name: 'Hide mask here' }).click();
  await expect(person.getByRole('list', { name: 'Mask fixes' })).toContainText('Hidden');
  await expect.poll(() => whiteInMiddle(page)).toBeGreaterThan(200);
  await app.close();
});

test('MediaPipe runs in the app: person masks are made for real footage', async () => {
  test.setTimeout(120_000);
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Masks'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  await waitForBackgroundTasks(page);
  await dropMedia(page, 'DJI_0001.MP4', 'lane-V1', { x: 4, y: 20 });
  await page
    .getByTestId('timeline')
    .getByRole('button', { name: 'Video clip DJI_0001.MP4' })
    .click();
  const person = page.getByRole('region', { name: 'Person' });
  await person.getByRole('button', { name: 'Find the person' }).click();
  // The model loads, runs on every frame, and the masks are ready (nobody's in a test pattern).
  await expect(person.getByRole('checkbox', { name: 'Person in front of text' })).toBeVisible({
    timeout: 60_000,
  });
  await app.close();
});
