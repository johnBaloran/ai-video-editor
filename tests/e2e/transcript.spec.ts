import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { fakeWhisperPath } from '../support/fake-whisper';
import {
  dropMedia,
  launchApp,
  makeCard,
  makeTempDir,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
  waitForBackgroundTasks,
} from './helpers';

test('transcripts: transcribe, read word by word, jump to a word, search speech, export subtitles', async () => {
  test.setTimeout(90_000);
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  mkdirSync(card, { recursive: true });
  makeCard(card);
  // A stand-in for whisper.cpp that "hears" a fixed transcript.
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'), {
    AVE_TEST_WHISPER: fakeWhisperPath(),
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Speech'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [card]);
  await sendMenuAction(app, 'media.importFolder');
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  await waitForBackgroundTasks(page);

  await page.getByRole('option', { name: 'DJI_0001.MP4' }).click();
  const section = page.getByRole('region', { name: 'Transcript' });
  await section.getByRole('button', { name: 'Transcribe' }).click();
  const text = section.getByLabel('Transcript text');
  await expect(text).toContainText('Hello and welcome back.', { timeout: 30_000 });
  await expect(text.getByRole('paragraph')).toHaveCount(2);
  // A word jumps the Source viewer to when it's said: "welcome" at 0.6 s (29.97 fps → frame 17).
  await text.getByRole('button', { name: 'welcome' }).click();
  await expect(page.getByTestId('viewer-timecode')).toHaveText('00:00:00;17');

  // Correct a misheard word: search follows the correction.
  await text.getByRole('button', { name: 'Correct sentence 2' }).click();
  const field = section.getByLabel('Corrected sentence');
  await expect(field).toHaveValue('Um, today we make coffee.');
  await field.fill('Um, today we make espresso.');
  await field.press('Enter');
  await expect(text).toContainText('today we make espresso.');
  await page.getByLabel('Search media').fill('espresso');
  await expect(
    page.getByRole('region', { name: 'Moments in your footage' }).getByRole('button'),
  ).toHaveCount(1);
  await page.getByLabel('Search media').fill('coffee');
  await expect(page.getByRole('region', { name: 'Moments in your footage' })).toHaveCount(0);
  await page.getByLabel('Search media').fill('');
  // The corrected sentence is marked, and can go back to what Whisper heard (then forward again).
  await expect(text.getByRole('paragraph').nth(1)).toContainText('you');
  await text.getByRole('button', { name: 'Restore Whisper’s version of sentence 2' }).click();
  await expect(text).toContainText('today we make coffee.');
  await text.getByRole('button', { name: 'Correct sentence 2' }).click();
  await section.getByLabel('Corrected sentence').fill('Um, today we make espresso.');
  await section.getByLabel('Corrected sentence').press('Enter');
  await expect(text).toContainText('today we make espresso.');

  // The language it's spoken in, for the next transcription (undoable).
  const language = section.getByLabel('Spoken language');
  await expect(language).toHaveValue('auto');
  await language.selectOption('taglish');
  await expect(language).toHaveValue('taglish');
  await sendMenuAction(app, 'edit.undo');
  await expect(language).toHaveValue('auto');

  // Search finds what was said.
  await page.getByLabel('Search media').fill('make espresso');
  const moments = page.getByRole('region', { name: 'Moments in your footage' });
  await expect(moments.getByRole('button')).toHaveCount(1);
  await expect(moments).toContainText('DJI_0001.MP4');
  await page.getByLabel('Search media').fill('');

  // Export subtitles where the user chooses.
  const srt = join(makeTempDir('ave-e2e-export-'), 'speech.srt');
  await stubSaveDialog(app, srt);
  await section.getByRole('button', { name: 'Export subtitles…' }).click();
  await expect(page.getByText('Exported the subtitles.')).toBeVisible();
  expect(readFileSync(srt, 'utf8')).toContain(
    '00:00:00,100 --> 00:00:01,400\nHello and welcome back.',
  );

  // Tighten speech on the timeline: the 1.6 s of silence after "back." goes (a breath is kept).
  await dropMedia(page, 'DJI_0001.MP4', 'lane-V1', { x: 4, y: 20 });
  const timeline = page.getByTestId('timeline');
  await timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' }).click();
  const inspector = page.getByTestId('clip-inspector');
  await expect(inspector).toContainText('00:00:03:00'); // the whole 3 s clip
  const tighten = inspector.getByRole('region', { name: 'Tighten speech' });
  await expect(tighten.getByTestId('tighten-summary')).toHaveText(
    /^Removes 1 pause — 1\.\d s shorter\.$/,
  );
  await tighten.getByRole('button', { name: 'Tighten' }).click();
  await expect(inspector).toContainText('00:00:01:17'); // ends 0.15 s after "back."
  await expect(timeline.getByRole('button', { name: 'Audio clip DJI_0001.MP4' })).toHaveCount(1);
  await sendMenuAction(app, 'edit.undo');
  await expect(inspector).toContainText('00:00:03:00');
  await app.close();
});
