import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { launchApp, makeTempDir, waitForBackgroundTasks } from './helpers';

test('the demo opens a project made from generated media, and reopens it next time', async () => {
  test.setTimeout(90_000);
  const demo = makeTempDir('ave-e2e-demo-');
  const userData = join(demo, 'app-data');
  let app = await launchApp(userData, { AVE_DEMO_DIR: demo });
  let page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1100 });
  await expect(page.getByRole('status')).toContainText('Imported 4 items', { timeout: 60_000 });
  for (const name of ['DEMO_0001.MP4', 'DEMO_0002.MP4', 'DEMO_0003.MP4', 'beat-120bpm.wav']) {
    await expect(page.getByRole('option', { name })).toBeVisible();
  }
  // Two shooting days, for the "Recorded on" filter.
  await expect(page.getByLabel('Show').getByRole('option', { name: /Dec 2026 \(2\)/ })).toHaveCount(
    1,
  );
  await waitForBackgroundTasks(page);
  await app.close();
  expect(existsSync(join(demo, 'Demo project', 'project.sqlite'))).toBe(true);

  // Next time it just reopens — nothing regenerated or imported again.
  app = await launchApp(userData, { AVE_DEMO_DIR: demo });
  page = await app.firstWindow();
  await expect(page.getByRole('option', { name: 'DEMO_0003.MP4' })).toBeVisible();
  await expect(page.getByRole('option')).not.toHaveCount(0);
  await app.close();
});
