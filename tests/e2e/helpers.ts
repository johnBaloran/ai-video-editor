import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { _electron as electron, expect } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { z } from 'zod';

import type { MenuAction } from '../../src/shared/ipc';

/** A new temporary folder inside this run's folder (deleted when the run ends). */
export function makeTempDir(prefix: string): string {
  return mkdtempSync(join(process.env['AVE_E2E_TMP'] ?? tmpdir(), prefix));
}

/** Launches the built app with an isolated userData folder. */
export function launchApp(
  userDataDir: string,
  env: Readonly<Record<string, string>> = {},
): Promise<ElectronApplication> {
  return electron.launch({
    // A mock Keychain: tests never touch (or prompt for) the real macOS Keychain.
    args: ['.', '--use-mock-keychain'],
    env: { ...process.env, ...env, AVE_USER_DATA_DIR: userDataDir },
  });
}

/**
 * 320×180, 30 fps, 6 s, three shots: a still pattern; a pan (the picture moves left, so the camera
 * pans right); colour bars with the lens "covered" (black) on frames 140–147.
 */
export function makeShotsClip(path: string): void {
  runFfmpeg([
    ...['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:d=0.04'],
    ...['-f', 'lavfi', '-i', 'testsrc2=size=960x180:rate=30:d=0.04'],
    ...['-f', 'lavfi', '-i', 'smptebars=size=320x180:rate=30:d=2'],
    '-filter_complex',
    [
      '[0]loop=59:1,trim=end_frame=60,setpts=N/30/TB[a]',
      "[1]loop=59:1,trim=end_frame=60,setpts=N/30/TB,crop=320:180:x='n*4':y=0[b]",
      "[2]drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='between(n,20,27)'[c]",
      '[a][b][c]concat=n=3:v=1:a=0,format=yuv420p[v]',
    ].join(';'),
    ...['-map', '[v]', '-c:v', 'libx264', '-crf', '12', path],
  ]);
}

/** 640×360, 25 fps, 2 s: a red block over the middle (x 30–70 %, y 20–80 %) on blue. */
export function makeRedBlock(path: string): void {
  runFfmpeg([
    ...['-f', 'lavfi', '-i', 'color=c=blue:size=640x360:rate=25:d=2'],
    ...['-vf', 'drawbox=x=192:y=72:w=256:h=216:color=red:t=fill'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '10', path],
  ]);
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

/**
 * Makes the next right-click menu choose the item labelled `choose` ("Volume › +3 dB" for a
 * submenu item; null dismisses it). Native menus can't be clicked from Playwright, so this swaps
 * in a menu whose popup clicks that item — through the same handler a real click runs.
 */
export async function stubContextMenu(
  app: ElectronApplication,
  choose: string | null,
): Promise<void> {
  await app.evaluate(({ Menu }, wanted) => {
    const original = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template) => {
      Menu.buildFromTemplate = original;
      const menu = original(template);
      const offered: { label: string; enabled: boolean; toolTip: string }[] = [];
      // Submenus are null at run time where the types say undefined, so go by the item type.
      const children = (entry: Electron.MenuItem): Electron.MenuItem[] =>
        entry.type === 'submenu' ? (entry.submenu?.items ?? []) : [];
      const all = menu.items
        .filter((entry) => entry.type !== 'separator')
        .flatMap((entry) =>
          entry.type === 'submenu'
            ? children(entry)
                .filter((child) => child.type !== 'separator')
                .map((child) => ({ label: `${entry.label} › ${child.label}`, item: child }))
            : [{ label: entry.label, item: entry }],
        );
      for (const { label, item } of all) {
        offered.push({ label, enabled: item.enabled, toolTip: item.toolTip });
      }
      Reflect.set(globalThis, 'aveLastContextMenu', offered);
      menu.popup = (options) => {
        const target = all.find((candidate) => candidate.label === wanted)?.item;
        if (target?.enabled === true) {
          // MenuItem.click is typed loosely; this runs the item's own click handler.
          Reflect.apply(target.click, target, []);
        }
        options?.callback?.();
      };
      return menu;
    };
  }, choose);
}

/** The items the last right-click menu offered (after stubContextMenu). */
export async function lastContextMenu(
  app: ElectronApplication,
): Promise<{ label: string; enabled: boolean; toolTip: string }[]> {
  const raw = await app.evaluate((): unknown => Reflect.get(globalThis, 'aveLastContextMenu'));
  return z
    .array(z.object({ label: z.string(), enabled: z.boolean(), toolTip: z.string() }))
    .parse(raw);
}

export async function menuAccelerator(
  app: ElectronApplication,
  id: MenuAction,
): Promise<string | null> {
  return app.evaluate(({ Menu }, itemId) => {
    return Menu.getApplicationMenu()?.getMenuItemById(itemId)?.accelerator ?? null;
  }, id);
}

/** FFmpeg or FFprobe from Homebrew, /usr/local or PATH. */
function findTool(name: 'ffmpeg' | 'ffprobe'): string {
  const found = [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, name].find((candidate) => {
    try {
      execFileSync(candidate, ['-version']);
      return true;
    } catch {
      return false;
    }
  });
  if (found === undefined) {
    throw new Error(`E2E media tests need ${name}: brew install ffmpeg`);
  }
  return found;
}

function runFfmpeg(args: string[]): void {
  execFileSync(findTool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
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

/** The kinds of streams in a media file ("video", "audio"). */
export function probeStreams(path: string): string {
  return execFileSync(findTool('ffprobe'), [
    '-v',
    'error',
    '-show_entries',
    'stream=codec_type',
    '-of',
    'csv=p=0',
    path,
  ]).toString();
}

/** Mean RGB of each cell of a columns × rows grid over frame `frame` of a video. */
export function gridOfFrame(path: string, frame: number, columns: number, rows: number): number[] {
  const raw = execFileSync(findTool('ffmpeg'), [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    path,
    '-vf',
    // To RGB at full size first: shrinking 4:2:0 YUV to a tiny grid bleeds colour between cells.
    `select=eq(n\\,${String(frame)}),format=rgb24,scale=${String(columns)}:${String(rows)}:flags=area`,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  ]);
  return Array.from(raw.subarray(0, columns * rows * 3));
}

/**
 * Drags a media item onto a timeline lane and waits for the drop to land. Playwright's synthetic
 * HTML5 drag occasionally misses under full-suite load; the drag is retried only if no new clip
 * appeared, so a slow drop can never add the clip twice.
 */
export async function dropMedia(
  page: Page,
  mediaName: string,
  laneTestId: string,
  position: { readonly x: number; readonly y: number },
): Promise<void> {
  const clips = page.getByTestId('timeline').getByTestId('timeline-clip');
  const before = await clips.count();
  for (let attempt = 0; attempt < 3; attempt++) {
    await page
      .getByRole('option', { name: mediaName })
      // Several pointer moves, like a hand: a slow machine then sees a drag-over at the target,
      // not only at the start, so the drop lands where it's aimed.
      .dragTo(page.getByTestId('timeline').getByTestId(laneTestId), {
        targetPosition: position,
        steps: 10,
      });
    try {
      await expect.poll(() => clips.count(), { timeout: 4_000 }).toBeGreaterThan(before);
      return;
    } catch {
      // The drop didn't register: drag again.
    }
  }
  throw new Error(`Dropping ${mediaName} on ${laneTestId} never landed`);
}

/** Mean RGB of a columns × rows grid over the program canvas's 16:9 frame (see gridOfFrame). */
export function previewGrid(canvas: Locator, columns: number, rows: number): Promise<number[]> {
  return canvas.evaluate(
    (element: HTMLCanvasElement, [gridColumns = 1, gridRows = 1]: number[]) => {
      const boxWidth = Math.min(element.width, (element.height * 16) / 9);
      const boxHeight = (boxWidth * 9) / 16;
      const data = element
        .getContext('2d')
        ?.getImageData(
          Math.round((element.width - boxWidth) / 2),
          Math.round((element.height - boxHeight) / 2),
          Math.round(boxWidth),
          Math.round(boxHeight),
        );
      const cells: number[] = [];
      if (data === undefined) {
        return cells;
      }
      for (let gy = 0; gy < gridRows; gy++) {
        for (let gx = 0; gx < gridColumns; gx++) {
          const sum = [0, 0, 0];
          let n = 0;
          for (
            let y = Math.floor((gy * data.height) / gridRows);
            y < Math.floor(((gy + 1) * data.height) / gridRows);
            y += 2
          ) {
            for (
              let x = Math.floor((gx * data.width) / gridColumns);
              x < Math.floor(((gx + 1) * data.width) / gridColumns);
              x += 2
            ) {
              const at = (y * data.width + x) * 4;
              sum[0] = (sum[0] ?? 0) + (data.data[at] ?? 0);
              sum[1] = (sum[1] ?? 0) + (data.data[at + 1] ?? 0);
              sum[2] = (sum[2] ?? 0) + (data.data[at + 2] ?? 0);
              n++;
            }
          }
          cells.push(...sum.map((v) => v / Math.max(1, n)));
        }
      }
      return cells;
    },
    [columns, rows],
  );
}

/** An element's box once it has stopped moving (two reads 100 ms apart agree). */
export async function stableBox(
  locator: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  let last = await locator.boundingBox();
  for (let i = 0; i < 50; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const next = await locator.boundingBox();
    if (
      next !== null &&
      last !== null &&
      Math.abs(next.x - last.x) < 0.5 &&
      Math.abs(next.width - last.width) < 0.5
    ) {
      return next;
    }
    last = next;
  }
  if (last === null) {
    throw new Error('Element never laid out');
  }
  return last;
}
