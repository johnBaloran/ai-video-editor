import { expect, test } from '@playwright/test';

import { launchApp, makeTempDir } from './helpers';

test('app launches with a secure, working renderer', async () => {
  const app = await launchApp(makeTempDir('ave-e2e-userdata-'));
  try {
    const page = await app.firstWindow();

    await expect(page).toHaveTitle('AI Video Editor');
    await expect(page.getByRole('heading', { name: 'AI Video Editor' })).toBeVisible();
    await expect(page.getByText('No recent projects yet.')).toBeVisible();

    const renderer = await page.evaluate(() => ({
      hasRequire: 'require' in globalThis,
      hasProcess: 'process' in globalThis,
      apiKeys: Object.keys(window.api).sort(),
      popupBlocked: window.open('https://example.com') === null,
    }));
    expect(renderer).toEqual({
      hasRequire: false,
      hasProcess: false,
      apiKeys: ['invoke', 'on'],
      popupBlocked: true,
    });
  } finally {
    await app.close();
  }
});
