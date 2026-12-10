import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { MediaTools } from '../../src/main/media/media-service';
import { applyLut, compileLut, cubeFile, NEUTRAL_COLOUR } from '../../src/shared/colour/grade';
import { requireTools } from '../support/media-fixtures';

let tools: MediaTools;
let temp: string;

beforeAll(async () => {
  tools = await requireTools();
  temp = mkdtempSync(join(tmpdir(), 'ave-lut-'));
});
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

const SIZE = '96x54';

/** A colourful test frame as raw 8-bit RGB, optionally through a filter chain. */
function frame(filters: string): Buffer {
  return execFileSync(tools.ffmpeg, [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=s=${SIZE}:d=1,trim=end_frame=1,format=rgb24${filters}`,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  ]);
}

describe('colour LUT through FFmpeg', () => {
  it('lut3d (via planar float RGB) matches our own lookup: same axis order, same result', () => {
    const lut = compileLut({
      ...NEUTRAL_COLOUR,
      exposure: 0.6,
      temperature: 45,
      contrast: 25,
      saturation: -30,
    });
    const cube = join(temp, 'grade.cube');
    writeFileSync(cube, cubeFile(lut));
    const input = frame('');
    const ffmpeg = frame(`,format=gbrpf32le,lut3d=file=${cube}:interp=trilinear,format=rgb24`);
    expect(ffmpeg.length).toBe(input.length);

    let total = 0;
    let worst = 0;
    for (let i = 0; i < input.length; i += 3) {
      const ours = applyLut(lut, [
        (input[i] ?? 0) / 255,
        (input[i + 1] ?? 0) / 255,
        (input[i + 2] ?? 0) / 255,
      ]);
      for (let c = 0; c < 3; c++) {
        const diff = Math.abs(Math.round((ours[c] ?? 0) * 255) - (ffmpeg[i + c] ?? 0));
        total += diff;
        worst = Math.max(worst, diff);
      }
    }
    // The grade moves pixels by tens of levels; a wrong axis order would differ by as much.
    expect(total / input.length).toBeLessThan(0.6);
    expect(worst).toBeLessThanOrEqual(2);
    // And it really did change the picture.
    expect(input.equals(ffmpeg)).toBe(false);
  });
});
