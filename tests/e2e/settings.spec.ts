import { expect, test } from '@playwright/test';

import { launchApp, makeTempDir, sendMenuAction } from './helpers';

const KEY = 'sk-ant-api03-e2e-made-up-key-0123456789abcdefWXYZ';

test('settings: turn AI on, save a Claude key (never shown again), keep it across restarts, remove it', async () => {
  const userData = makeTempDir('ave-e2e-userdata-');
  let app = await launchApp(userData);
  let page = await app.firstWindow();
  // Settings work before any project is open.
  await expect(page.getByRole('button', { name: 'New Project…' })).toBeVisible();
  await sendMenuAction(app, 'app.settings');
  let dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByRole('list', { name: 'What gets sent' })).toContainText(
    'Never your video files',
  );
  const toggle = dialog.getByRole('checkbox', { name: 'Use Claude for AI features' });
  await expect(toggle).not.toBeChecked(); // off by default
  await toggle.check();
  await dialog.getByLabel('Claude API key').fill('not a key');
  await dialog.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByText(/Invalid request/)).toBeVisible();
  await dialog.getByLabel('Claude API key').fill(KEY);
  await dialog.getByRole('button', { name: 'Save key' }).click();
  await expect(dialog.getByTestId('api-key-saved')).toContainText('…WXYZ');
  // The page never holds the key once saved.
  expect(await page.content()).not.toContain(KEY);
  // Transcription: the speech model isn't here yet, so its one-time download is offered
  // (not clicked — tests never download it).
  const transcription = dialog.getByRole('region', { name: 'Transcription' });
  await expect(transcription.getByTestId('whisper-status')).toContainText('whisper.cpp');
  await expect(transcription.getByLabel('Speech model')).toHaveValue('large-v3-turbo-q5_0');
  await expect(transcription.getByRole('button', { name: 'Download (574 MB)' })).toBeVisible();
  await expect(transcription).toContainText('huggingface.co');
  await transcription.getByLabel('Speech model').selectOption('base.en');
  await expect(transcription.getByRole('button', { name: 'Download (148 MB)' })).toBeVisible();
  await transcription.getByLabel('Speech model').selectOption('large-v3-turbo');

  await dialog.getByRole('button', { name: 'Done' }).click();
  await app.close();

  // A restart keeps both the setting and the key.
  app = await launchApp(userData);
  page = await app.firstWindow();
  await expect(page.getByRole('button', { name: 'New Project…' })).toBeVisible();
  await sendMenuAction(app, 'app.settings');
  dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByRole('checkbox', { name: 'Use Claude for AI features' })).toBeChecked();
  await expect(dialog.getByTestId('api-key-saved')).toContainText('…WXYZ');
  await dialog.getByRole('button', { name: 'Remove key' }).click();
  await expect(dialog.getByLabel('Claude API key')).toBeVisible();
  await app.close();
});
