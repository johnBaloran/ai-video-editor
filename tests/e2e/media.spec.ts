import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  stableBox,
  launchApp,
  makeCard,
  makeClickTrack,
  makeReel,
  makeTempDir,
  sendMenuAction,
  stubOpenDialog,
  stubSaveDialog,
  waitForBackgroundTasks,
} from './helpers';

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

test('references: imported read-only, kept apart from footage, never placed on a timeline', async () => {
  const card = join(makeTempDir('ave-e2e-card-'), 'card');
  makeCard(card);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Styles'));
  await page.getByRole('button', { name: 'New Project…' }).click();

  // Import Reference… (⌥⌘I) brings the reel in as a reference.
  await stubOpenDialog(app, [join(card, 'DJI_0001.MP4')]);
  await sendMenuAction(app, 'media.importReference');
  await expect(page.getByRole('status')).toContainText('Imported 1 item');

  // Not among footage; only in References, with a REF badge and an explanation.
  const scope = page.getByRole('combobox').first();
  await expect(page.getByRole('option', { name: 'DJI_0001.MP4' })).toHaveCount(0);
  await expect(page.getByText('All media (0)')).toBeAttached();
  await scope.selectOption('references');
  const reel = page.getByRole('option', { name: 'DJI_0001.MP4' });
  await expect(reel).toBeVisible();
  await expect(reel.getByText('REF')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import reference…' })).toBeVisible();
  await reel.click();
  await expect(page.getByTestId('reference-note')).toContainText('read-only');

  // It's measured automatically: pacing stats, a shot strip and a contact sheet.
  const analysis = page.getByRole('region', { name: 'Reference analysis' });
  await expect(analysis).toBeVisible({ timeout: 30_000 });
  await expect(analysis).toContainText('Cuts per minute');
  // Its sound gets a tempo measurement too (a steady tone has no beat).
  await expect(analysis).toContainText(/Tempo(no steady beat|[\d.]+ BPM)/, { timeout: 30_000 });
  await expect(analysis.getByTestId('shot-strip')).toBeVisible();
  const sheet = analysis.getByRole('img', { name: /Contact sheet/ });
  await expect
    .poll(() => sheet.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  expect(await reel.getAttribute('draggable')).toBe('false');

  // It can be viewed, but ". " (overwrite at playhead) refuses to place it.
  await reel.dblclick();
  await expect
    .poll(() =>
      page
        .getByTestId('source-viewer')
        .locator('video')
        .evaluate((v: HTMLVideoElement) => v.readyState),
    )
    .toBeGreaterThanOrEqual(2);
  await page.getByTestId('viewer-timecode').click();
  await page.keyboard.press('.');
  await expect(page.getByText("That's a reference")).toBeVisible();
  await expect(page.getByTestId('timeline').getByTestId('timeline-clip')).toHaveCount(0);

  await app.close();
});

test('recipes: reference → Make recipe → edit slots → undo → save as template → reuse', async () => {
  const reel = join(makeTempDir('ave-e2e-reel-'), 'style-reel.mp4');
  makeReel(reel);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Recipes'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [reel]);
  await sendMenuAction(app, 'media.importReference');
  await page.getByRole('combobox').first().selectOption('references');
  await page.getByRole('option', { name: 'style-reel.mp4' }).click();
  const analysis = page.getByRole('region', { name: 'Reference analysis' });
  await expect(analysis).toBeVisible({ timeout: 30_000 });

  // One slot per measured shot (4).
  await analysis.getByRole('button', { name: 'Make recipe' }).click();
  const editor = page.getByRole('dialog', { name: 'Recipe' });
  const slots = editor.getByTestId('recipe-slot');
  await expect(slots).toHaveCount(4);
  await expect(editor.getByLabel('Recipe name')).toHaveValue('style-reel');

  // Shot list: what to film, with camera hints from how much each reference shot moves.
  await editor.getByRole('button', { name: 'Shot list' }).click();
  const shotListDialog = page.getByRole('dialog', { name: 'Shot list' });
  await expect(shotListDialog.getByTestId('shot-list-row')).toHaveCount(4);
  await expect(shotListDialog.getByTestId('shot-list-row').first()).toContainText('steady');
  await shotListDialog.getByRole('button', { name: 'Copy as text' }).click();
  await expect(page.getByText('Shot list copied')).toBeVisible();
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(copied).toContain('Shot list — style-reel');
  await shotListDialog.getByRole('button', { name: 'Done' }).click();

  // Edit: a note, one more slot; Save is one undoable edit.
  await editor.getByLabel('Slot 1 note').fill('wide establishing');
  await editor.getByRole('button', { name: '+ Add slot' }).click();
  await expect(slots).toHaveCount(5);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await sendMenuAction(app, 'edit.undo');
  await expect(slots).toHaveCount(4);
  await expect(editor.getByLabel('Slot 1 note')).toHaveValue('');

  // Save as a template, then use it from the library: a second recipe opens.
  await editor.getByRole('button', { name: 'Save as template' }).click();
  await expect(page.getByText('as a template for every project')).toBeVisible();
  await editor.getByRole('button', { name: 'Close' }).click();
  await page.getByTestId('timeline').getByRole('button', { name: 'Recipes' }).click();
  const library = page.getByRole('dialog', { name: 'Recipes' });
  await expect(library.getByText('style-reel')).toHaveCount(2); // the recipe and the template
  await library.getByRole('button', { name: 'Use' }).click();
  const copy = page.getByRole('dialog', { name: 'Recipe' });
  await expect(copy.getByTestId('recipe-slot')).toHaveCount(4);

  // Import music (a 120 BPM click track), wait for its beats, then generate a sequence.
  const song = join(makeTempDir('ave-e2e-music-'), 'click-120.wav');
  makeClickTrack(song, 120);
  await copy.getByRole('button', { name: 'Close' }).click();
  await stubOpenDialog(app, [song]);
  await sendMenuAction(app, 'media.importFiles');
  await page.getByRole('combobox').first().selectOption('all');
  await page.getByRole('option', { name: 'click-120.wav' }).click();
  await expect(page.getByText('120.0 BPM')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('timeline').getByRole('button', { name: 'Recipes' }).click();
  await page
    .getByRole('dialog', { name: 'Recipes' })
    .getByRole('button', { name: 'Open' })
    .first()
    .click();
  const recipeDialog = page.getByRole('dialog', { name: 'Recipe' });
  await recipeDialog.getByLabel('Music').selectOption({ label: 'click-120.wav (120 BPM)' });
  await recipeDialog.getByRole('button', { name: 'Generate sequence' }).click();

  // A new sequence, the music on A1 and one marked slot per recipe slot. It keeps the project's
  // landscape shape (no footage yet), not the vertical reference's.
  await expect(page.getByTestId('sequence-summary')).toContainText('style-reel — click-120.wav');
  await expect(page.getByTestId('sequence-summary')).toContainText('1920×1080');
  const timeline = page.getByTestId('timeline');
  await expect(timeline.getByTestId('timeline-marker')).toHaveCount(4);
  await expect(timeline.getByRole('button', { name: 'Audio clip click-120.wav' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Timeline' })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  // One undo removes the whole generated sequence; redo brings it back.
  await sendMenuAction(app, 'edit.undo');
  await expect(page.getByTestId('sequence-summary')).toContainText('Sequence 1');
  await sendMenuAction(app, 'edit.redo');
  await timeline.getByRole('combobox', { name: 'Sequence' }).selectOption({ index: 1 });
  await expect(timeline.getByTestId('timeline-marker')).toHaveCount(4);

  // Loose match: same feel, fitted to the music — the pattern repeats to the end of the 20 s track.
  await timeline.getByRole('button', { name: 'Recipes' }).click();
  await page
    .getByRole('dialog', { name: 'Recipes' })
    .getByRole('button', { name: 'Open' })
    .first()
    .click();
  const looseDialog = page.getByRole('dialog', { name: 'Recipe' });
  await looseDialog.getByRole('radio', { name: 'Loose' }).click();
  await looseDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await looseDialog.getByLabel('Music').selectOption({ label: 'click-120.wav (120 BPM)' });
  await looseDialog.getByRole('button', { name: 'Generate sequence' }).click();
  await expect.poll(() => timeline.getByTestId('timeline-marker').count()).toBeGreaterThan(8);

  await app.close();
});

test('filling slots: drop a clip into a slot, auto-fill the rest, undo', async () => {
  const dir = makeTempDir('ave-e2e-fill-');
  const card = join(dir, 'card');
  makeCard(card);
  const reel = join(dir, 'style-reel.mp4');
  makeReel(reel);
  const song = join(dir, 'click-120.wav');
  makeClickTrack(song, 120);
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  const page = await app.firstWindow();
  // The same window size everywhere: on a small screen the timeline scrolls, and slots move.
  await page.setViewportSize({ width: 1600, height: 1100 });
  await stubSaveDialog(app, join(makeTempDir('ave-e2e-projects-'), 'Fill'));
  await page.getByRole('button', { name: 'New Project…' }).click();
  await stubOpenDialog(app, [join(card, 'DJI_0001.MP4'), song]);
  await sendMenuAction(app, 'media.importFiles');
  // Wait before re-stubbing the dialog, or the second stub can answer the first import.
  await expect(page.getByRole('status')).toContainText('Imported 2 items');
  await stubOpenDialog(app, [reel]);
  await sendMenuAction(app, 'media.importReference');

  // Reference → recipe → generated sequence with 4 slots on the 120 BPM track.
  const scope = page.getByRole('combobox').first();
  await scope.selectOption('references');
  await page.getByRole('option', { name: 'style-reel.mp4' }).click();
  await page.getByRole('button', { name: 'Make recipe' }).click({ timeout: 30_000 });
  const recipe = page.getByRole('dialog', { name: 'Recipe' });
  await expect(recipe.getByLabel('Music')).toContainText('120 BPM', { timeout: 30_000 });
  await recipe.getByLabel('Music').selectOption({ label: 'click-120.wav (120 BPM)' });
  await recipe.getByRole('button', { name: 'Generate sequence' }).click();
  const timeline = page.getByTestId('timeline');
  const slots = timeline.locator('[data-testid="timeline-marker"]');
  await expect(slots).toHaveCount(4);
  await timeline.getByRole('button', { name: 'Zoom to fit' }).click();

  // Drag the clip into slot 2: it fills exactly that slot's range on V1.
  await scope.selectOption('all');
  const clip = page.getByRole('option', { name: 'DJI_0001.MP4' });
  const lane = timeline.getByTestId('lane-V1');
  const placed = timeline.getByRole('button', { name: 'Video clip DJI_0001.MP4' });
  await waitForBackgroundTasks(page);
  // Aim only once the layout has settled (zoom to fit can still be applying on a slow
  // machine), and drag again with fresh measurements if the drop didn't register.
  for (let attempt = 0; attempt < 3; attempt++) {
    const slot2 = await stableBox(slots.nth(1));
    const laneBox = await stableBox(lane);
    await clip.dragTo(lane, {
      targetPosition: { x: slot2.x - laneBox.x + slot2.width / 2, y: 20 },
      steps: 10,
    });
    try {
      await expect(placed).toHaveCount(1, { timeout: 4_000 });
      break;
    } catch {
      // The drop didn't land: measure and drag again.
    }
  }
  await expect(placed).toHaveCount(1);
  // Compared with where slot 2 is now (the timeline may have scrolled since it was aimed at).
  const placedBox = await stableBox(placed);
  const slot2 = await stableBox(slots.nth(1));
  expect(Math.abs(placedBox.x - slot2.x)).toBeLessThan(2);
  expect(Math.abs(placedBox.width - slot2.width)).toBeLessThan(2);
  // Picture only: the music on A1 is untouched, and nothing was added to A1.
  await expect(timeline.getByRole('button', { name: /Audio clip/ })).toHaveCount(1);

  // Fill slots with the selected clip: it fills the first empty slot (1 of 3).
  await clip.click();
  await timeline.getByRole('button', { name: /Fill empty slots/ }).click();
  await expect(placed).toHaveCount(2);
  await expect(page.getByText('Filled 1 of 3 slots')).toBeVisible();
  await sendMenuAction(app, 'edit.undo');
  await expect(placed).toHaveCount(1);

  // Compare: the reference follows the playhead slot by slot.
  await page.getByRole('tab', { name: 'Compare' }).click();
  const shotLabel = page.getByTestId('compare-shot');
  await timeline.getByTestId('lane-V2').click({ position: { x: 2, y: 10 } });
  await page.keyboard.press('Home');
  await expect(shotLabel).toContainText('Shot 1 of 4');
  await page.keyboard.press('Alt+ArrowDown');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(shotLabel).toContainText('Shot 3 of 4');

  // And it plays: from the start, the sequence and the reference advance together.
  await page.keyboard.press('Home');
  await page.getByRole('button', { name: 'Play timeline' }).click();
  await expect(shotLabel).toContainText('Shot 2 of 4', { timeout: 5_000 });
  await page.getByRole('button', { name: 'Pause timeline' }).click();
  const reference = page.getByTestId('compare-reference').locator('video');
  expect(await reference.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5);

  await app.close();
});
