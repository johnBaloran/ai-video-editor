import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  launchApp,
  makeShotsClip,
  makeTempDir,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
  waitForBackgroundTasks,
} from './helpers';

test('shot descriptions: only with AI on, shown before sending, then editable and searchable', async () => {
  test.setTimeout(90_000);
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  mkdirSync(card, { recursive: true });
  makeShotsClip(join(card, 'shots.mp4'));
  // A stand-in for Claude: no network, no key spent.
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'), { AVE_TEST_CLAUDE: 'fake' });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Describe'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 1 item');
  await waitForBackgroundTasks(page);

  await page.getByRole('option', { name: 'shots.mp4' }).click();
  const shots = page.getByRole('region', { name: 'Shots' });
  await shots.getByRole('button', { name: 'Analyse shots' }).click();
  await expect(shots.getByRole('list', { name: 'Shot list' }).getByRole('listitem')).toHaveCount(
    3,
    {
      timeout: 30_000,
    },
  );
  // AI is off: no way to send anything, just a pointer to Settings.
  await expect(shots).toContainText('Turn on AI and add your Claude key in Settings');
  await expect(shots.getByRole('button', { name: 'Describe with Claude…' })).toHaveCount(0);

  await sendMenuAction(app, 'app.settings');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('checkbox', { name: 'Use Claude for AI features' }).check();
  await settings
    .getByLabel('Claude API key')
    .fill('sk-ant-api03-e2e-made-up-key-0123456789abcdefWXYZ');
  await settings.getByRole('button', { name: 'Save key' }).click();
  await expect(settings.getByTestId('api-key-saved')).toBeVisible();
  await settings.getByRole('button', { name: 'Done' }).click();

  // What would be sent is shown first; cancelling sends nothing.
  await shots.getByRole('button', { name: 'Describe with Claude…' }).click();
  const confirm = shots.getByRole('group', { name: 'Send to Claude' });
  await expect(confirm).toContainText('This sends 3 still frames');
  await expect(confirm.getByRole('img', { name: 'The frames that will be sent' })).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(shots.getByLabel('Shot description')).toHaveCount(0);
  await shots.getByRole('button', { name: 'Describe with Claude…' }).click();
  await shots.getByRole('button', { name: 'Send to Claude' }).click();
  const descriptions = shots.getByLabel('Shot description');
  await expect(descriptions).toHaveCount(3, { timeout: 30_000 });
  await expect(descriptions.nth(1)).toHaveValue('test description of shot 1');

  // Edit one; search finds the new words and jumps to that shot.
  await descriptions.nth(2).fill('colour bars on a television');
  await descriptions.nth(2).press('Enter');
  const search = page.getByLabel('Search media');
  await search.fill('television');
  const moments = page.getByRole('region', { name: 'Moments in your footage' });
  await expect(moments.getByRole('button')).toHaveCount(1);
  await moments.getByRole('button').click();
  await expect(page.getByTestId('viewer-timecode')).toHaveText('00:00:04:00');
  await search.fill('');

  // Fill slots by content: two one-second slots; the first asks for the television.
  await page.getByRole('option', { name: 'shots.mp4' }).click({ modifiers: ['Meta'] }); // deselect
  await page.getByRole('tab', { name: 'Timeline' }).click();
  const timeline = page.getByTestId('timeline');
  const ruler = timeline.getByTestId('timeline-ruler');
  const note = page.getByLabel('Marker note');
  await ruler.click({ position: { x: 1, y: 10 } });
  await page.keyboard.press('Shift+M');
  await note.fill('a television, steady');
  await note.blur();
  await ruler.click({ position: { x: 81, y: 10 } });
  await page.keyboard.press('Shift+M');
  await note.fill('anything');
  await note.blur();
  await expect(timeline.getByTestId('timeline-marker')).toHaveCount(2);
  await timeline.getByRole('button', { name: /Fill empty slots/ }).click();
  await expect(
    page.getByText(/Filled 2 of 2 slots by content — slot 1: .*matches “television”/),
  ).toBeVisible();
  const placed = timeline.getByRole('button', { name: 'Video clip shots.mp4' });
  await expect(placed).toHaveCount(2);
  // Slot 1 holds the middle of the bars shot (frames 120–180): it starts at frame 135.
  await placed.first().click();
  await expect(page.getByTestId('clip-inspector')).toContainText('00:00:04:15');
  // One undoable edit.
  await sendMenuAction(app, 'edit.undo');
  await expect(placed).toHaveCount(0);
  await app.close();
});
