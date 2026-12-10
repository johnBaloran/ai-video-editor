import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { proxyFilters } from '../../src/main/media/derive';
import type { MediaTools } from '../../src/main/media/media-service';
import { cubeFile, sampleLut } from '../../src/shared/colour/grade';
import { hlgToRec709 } from '../../src/shared/colour/hlg';
import { requireTools } from '../support/media-fixtures';

let tools: MediaTools;
let temp: string;
let cube: string;

beforeAll(async () => {
  tools = await requireTools();
  temp = mkdtempSync(join(tmpdir(), 'ave-hlg-'));
  // A project folder name that needs escaping in a filter graph.
  const dir = join(temp, "It's a, test");
  mkdirSync(dir);
  cube = join(dir, 'hlg-to-rec709.cube');
  writeFileSync(cube, cubeFile(sampleLut(hlgToRec709)));
});
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

const ffmpeg = (args: string[]): Buffer =>
  execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args]);

/** A solid HLG patch: `colour` as BT.2020 R'G'B' code values, 10-bit, tagged HLG. */
function hlgPatch(colour: string, path: string): void {
  ffmpeg([
    ...['-f', 'lavfi', '-i', `color=c=${colour}:s=64x64:d=0.2`],
    ...['-vf', 'scale=out_color_matrix=bt2020:out_range=tv,format=yuv420p10le'],
    ...['-c:v', 'libx265', '-x265-params', 'log-level=error:lossless=1'],
    ...['-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc'],
    '-y',
    path,
  ]);
}

/** The middle pixel after the proxy's picture filters, as 8-bit RGB. */
function throughProxyFilters(path: string): number[] {
  const raw = ffmpeg([
    ...['-i', path, '-frames:v', '1'],
    ...['-vf', `${proxyFilters(64, cube)},scale=in_color_matrix=bt709:in_range=tv,format=rgb24`],
    ...['-f', 'rawvideo', '-'],
  ]);
  const at = (32 * 64 + 32) * 3;
  return [raw[at] ?? 0, raw[at + 1] ?? 0, raw[at + 2] ?? 0];
}

describe('HLG proxies through FFmpeg', () => {
  it('convert HLG grey and red to what our own conversion predicts', () => {
    for (const [colour, rgb] of [
      ['0x808080', [128 / 255, 128 / 255, 128 / 255]],
      ['0xC04020', [192 / 255, 64 / 255, 32 / 255]],
    ] as const) {
      const path = join(temp, `${colour}.mp4`);
      hlgPatch(colour, path);
      const expected = hlgToRec709(rgb).map((v) => v * 255);
      const actual = throughProxyFilters(path);
      actual.forEach((value, index) => {
        expect(
          Math.abs(value - (expected[index] ?? 0)),
          `${colour} channel ${String(index)}`,
        ).toBeLessThan(6);
      });
    }
  });
});
