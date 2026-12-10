import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { _electron as electron, expect } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';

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

function runFfmpeg(args: string[]): void {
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
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
}

/** A generated 4-shot "reference reel" (red, test pattern, blue, white) with sound — no real reels in tests. */
export function makeReel(path: string): void {
  runFfmpeg([
    ...['-f', 'lavfi', '-i', 'color=c=red:s=320x568:r=25:d=0.8'],
    ...['-f', 'lavfi', '-i', 'testsrc2=s=320x568:r=25:d=1.4'],
    ...['-f', 'lavfi', '-i', 'color=c=blue:s=320x568:r=25:d=0.6'],
    ...['-f', 'lavfi', '-i', 'color=c=white:s=320x568:r=25:d=1.2'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4'],
    '-filter_complex',
    '[0][1][2][3]concat=n=4:v=1:a=0,format=yuv420p[v]',
    ...['-map', '[v]', '-map', '4:a', '-c:v', 'libx264', '-g', '250', '-c:a', 'aac', '-shortest'],
    path,
  ]);
}

/** A generated click track at `bpm` (stands in for music; no real songs in tests). */
export function makeClickTrack(path: string, bpm: number, seconds = 20): void {
  const period = String(60 / bpm);
  runFfmpeg([
    ...['-f', 'lavfi', '-i'],
    `aevalsrc=exprs='0.8*sin(2*PI*1000*t)*exp(-200*mod(t\\,${period}))*lt(mod(t\\,${period})\\,0.03)':s=44100:d=${String(seconds)}`,
    path,
  ]);
}

/** Two tiny clips generated with FFmpeg (PATH or Homebrew). */
export function makeCard(root: string): void {
  mkdirSync(root, { recursive: true });
  const run = runFfmpeg;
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

/** A 16:9 transparent PNG "sticker": the left half solid red, the right half fully transparent. */
export function makeSticker(path: string): void {
  runFfmpeg([
    ...['-f', 'lavfi', '-i', 'color=c=red:s=640x360,format=rgba'],
    ...['-vf', "geq=r='255':g='0':b='0':a='if(lt(X,W/2),255,0)'", '-frames:v', '1', path],
  ]);
}

/** A phone-style vertical clip: landscape pixels with a 90° display rotation. */
export function makeRotatedClip(path: string): void {
  const raw = `${path}.raw.mp4`;
  runFfmpeg([
    ...['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '2'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', raw],
  ]);
  runFfmpeg(['-display_rotation', '90', '-i', raw, '-c', 'copy', path]);
}

/**
 * Waits until thumbnails, filmstrips and other background jobs have finished. Drag-and-drop
 * tests call this first: Playwright's synthetic HTML5 drag occasionally misses its drop while
 * the app is busy generating media under full-suite load.
 */
export async function waitForBackgroundTasks(page: Page): Promise<void> {
  await expect(page.getByText('Background tasks done')).toBeVisible({ timeout: 60_000 });
}
