import { _electron as electron, expect, test } from '@playwright/test';

test('app launches with a secure, working renderer', async () => {
  const app = await electron.launch({ args: ['.'] });
  try {
    const page = await app.firstWindow();

    await expect(page).toHaveTitle('AI Video Editor');
    await expect(page.getByRole('heading', { name: 'AI Video Editor' })).toBeVisible();
    await expect(page.getByTestId('versions')).toContainText('Electron');

    const renderer = await page.evaluate(() => ({
      hasRequire: 'require' in globalThis,
      hasProcess: 'process' in globalThis,
      hasApi: typeof window.api === 'object',
      popupBlocked: window.open('https://example.com') === null,
    }));
    expect(renderer).toEqual({
      hasRequire: false,
      hasProcess: false,
      hasApi: true,
      popupBlocked: true,
    });
  } finally {
    await app.close();
  }
});
