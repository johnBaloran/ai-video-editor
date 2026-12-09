import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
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

/** Two tiny clips generated with FFmpeg (PATH or Homebrew). */
export function makeCard(root: string): void {
  mkdirSync(root, { recursive: true });
  const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'ffmpeg'].find(
    (candidate) => {
      try {
        execFileSync(candidate, ['-version']);
        return true;
      } catch {
        return false;
      }
    },
  );
  if (ffmpeg === undefined) {
    throw new Error('E2E media tests need FFmpeg: brew install ffmpeg');
  }
  const run = (args: string[]): void => {
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  };
  run([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=30000/1001',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000',
    '-t',
    '3',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    join(root, 'DJI_0001.MP4'),
  ]);
  run(['-f', 'lavfi', '-i', 'sine=frequency=220', '-t', '2', join(root, 'ambience.wav')]);
}
