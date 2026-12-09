import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { launchApp, makeTempDir, menuAccelerator, sendMenuAction, stubSaveDialog } from './helpers';

const titleButton = (page: Page, name: string): ReturnType<Page['getByRole']> =>
  page.getByRole('button', { name, exact: true });

test('create → rename → undo/redo → quit → reopen from recents keeps everything', async () => {
  const userData = makeTempDir('ave-e2e-userdata-');
  const projectDir = join(makeTempDir('ave-e2e-projects-'), 'My Trip');

  // --- First session -----------------------------------------------------------------------
  const first = await launchApp(userData);
  const page = await first.firstWindow();

  await stubSaveDialog(first, projectDir);
  await page.getByRole('button', { name: 'New Project…' }).click();

  await expect(titleButton(page, 'My Trip')).toBeVisible();
  for (const panel of ['Media', 'Viewer', 'Inspector', 'Assistant', 'Timeline']) {
    await expect(page.getByRole('region', { name: panel })).toBeVisible();
  }
  await expect(page.getByTestId('ffmpeg-status')).toBeVisible();
  expect(existsSync(join(projectDir, 'project.sqlite'))).toBe(true);
  expect(existsSync(join(projectDir, 'cache/thumbnails'))).toBe(true);

  // Rename through the UI (an edit command).
  await titleButton(page, 'My Trip').click();
  await page.getByRole('textbox', { name: 'Project name' }).fill('Lisbon');
  await page.keyboard.press('Enter');
  await expect(titleButton(page, 'Lisbon')).toBeVisible();

  // Undo/redo through the menu path.
  expect(await menuAccelerator(first, 'edit.undo')).toBe('CmdOrCtrl+Z');
  expect(await menuAccelerator(first, 'edit.redo')).toBe('Shift+CmdOrCtrl+Z');
  await sendMenuAction(first, 'edit.undo');
  await expect(titleButton(page, 'My Trip')).toBeVisible();
  await sendMenuAction(first, 'edit.redo');
  await expect(titleButton(page, 'Lisbon')).toBeVisible();

  await first.close();

  // --- Second session: reopen from recents ---------------------------------------------------
  const second = await launchApp(userData);
  const picker = await second.firstWindow();

  const recent = picker.getByRole('button', { name: 'Open Lisbon' });
  await expect(recent).toBeVisible();
  await recent.click();
  await expect(titleButton(picker, 'Lisbon')).toBeVisible();

  // History survived the restart.
  await sendMenuAction(second, 'edit.undo');
  await expect(titleButton(picker, 'My Trip')).toBeVisible();

  // Close project returns to the picker.
  await sendMenuAction(second, 'project.close');
  await expect(picker.getByRole('button', { name: 'New Project…' })).toBeVisible();

  await second.close();
});

test('creating a project in a non-empty folder shows an error and stays on the picker', async () => {
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  const occupied = makeTempDir('ave-e2e-occupied-');
  writeFileSync(join(occupied, 'holiday.mp4'), 'x');

  await stubSaveDialog(app, occupied);
  await page.getByRole('button', { name: 'New Project…' }).click();

  await expect(page.getByRole('alert')).toContainText("already exists and isn't empty");
  await expect(page.getByRole('button', { name: 'New Project…' })).toBeVisible();
  await app.close();
});
