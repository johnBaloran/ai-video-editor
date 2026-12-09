import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { _electron as electron } from '@playwright/test';
import type { ElectronApplication } from '@playwright/test';

import type { MenuAction } from '../../src/shared/ipc';

export function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Launches the built app with an isolated userData folder. */
export function launchApp(userDataDir: string): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.'],
    env: { ...process.env, AVE_USER_DATA_DIR: userDataDir },
  });
}

/** Makes the next native save dialog "choose" `path` (dialogs can't be driven by Playwright). */
export async function stubSaveDialog(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, path);
}

/** Makes the next native open dialog "choose" `paths`. */
export async function stubOpenDialog(
  app: ElectronApplication,
  paths: readonly string[],
): Promise<void> {
  await app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [...filePaths] });
  }, paths);
}

/**
 * Simulates choosing a menu item. Native accelerators can't be triggered from Playwright, so this
 * sends the same event the menu item's click handler sends.
 */
export async function sendMenuAction(app: ElectronApplication, action: MenuAction): Promise<void> {
  await app.evaluate(({ BrowserWindow }, menuAction) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('menu:action', menuAction);
  }, action);
}

export async function menuAccelerator(
  app: ElectronApplication,
  id: MenuAction,
): Promise<string | null> {
  return app.evaluate(({ Menu }, itemId) => {
    return Menu.getApplicationMenu()?.getMenuItemById(itemId)?.accelerator ?? null;
  }, id);
}
