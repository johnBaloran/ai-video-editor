import { fakeClaudeClient } from '../../src/main/ai/claude-client';
import { describeShots } from '../../src/main/ai/describe-shots';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { directFrameMeter } from '../../src/main/media/frame-meter';
import type { MediaTools } from '../../src/main/media/media-service';
import { normaliseProbe, runFfprobe } from '../../src/main/media/probe';
import { analyseShots, shotSheetPath } from '../../src/main/media/shots-job';
import { FootageAnalysisSchema } from '../../src/shared/analysis/shots';
import type { MediaInfo } from '../../src/shared/model/media';
import { requireTools } from '../support/media-fixtures';

let temp: string;
let tools: MediaTools;
let clip: string;
let info: MediaInfo;

/**
 * 30 fps, 320×180, 6 s: 2 s of a still pattern; a cut to 2 s panning across a wide pattern (the
 * picture moves left 120 px/s = 0.375 frame widths a second); a cut to 2 s of colour bars with a
 * black-out (a "hand over the lens") on frames 20–27 of that shot (120 + 20 = frame 140).
 */
beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), 'ave-shots-'));
  tools = await requireTools();
  clip = join(temp, 'shots.mp4');
  execFileSync(tools.ffmpeg, [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:d=0.04'],
    ...['-f', 'lavfi', '-i', 'testsrc2=size=960x180:rate=30:d=0.04'],
    ...['-f', 'lavfi', '-i', 'smptebars=size=320x180:rate=30:d=2'],
    '-filter_complex',
    [
      '[0]loop=59:1,trim=end_frame=60,setpts=N/30/TB[a]',
      "[1]loop=59:1,trim=end_frame=60,setpts=N/30/TB,crop=320:180:x='n*4':y=0[b]",
      "[2]drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='between(n,20,27)'[c]",
      '[a][b][c]concat=n=3:v=1:a=0,format=yuv420p[v]',
    ].join(';'),
    ...['-map', '[v]', '-c:v', 'libx264', '-crf', '12', '-y', clip],
  ]);
  const probe = await runFfprobe(tools.ffprobe, clip);
  if (!probe.ok) {
    throw new Error('probe failed');
  }
  const normalised = normaliseProbe(probe.value);
  if (!normalised.ok) {
    throw new Error('probe failed');
  }
  info = normalised.value.info;
}, 60_000);

afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

describe('footage analysis through FFmpeg', () => {
  it('finds the shots, the pan and its direction, and the wipe', async () => {
    const video = info.video;
    if (video === null) {
      throw new Error('no video');
    }
    const output = join(temp, 'shots.json');
    const result = await analyseShots({
      ffmpeg: tools.ffmpeg,
      path: clip,
      video,
      durationUs: info.durationUs,
      output,
      meter: directFrameMeter(),
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });
    expect(result.ok).toBe(true);
    const analysis = FootageAnalysisSchema.parse(JSON.parse(readFileSync(output, 'utf8')));
    expect(analysis.frames).toBe(180);
    expect(analysis.shots.map((shot) => [shot.from, shot.to])).toEqual([
      [0, 60],
      [60, 120],
      [120, 180],
    ]);
    const [still, pan, bars] = analysis.shots;
    expect(still?.direction).toBe('still');
    expect(pan?.direction).toBe('left');
    expect(pan?.speed).toBeCloseTo(0.375, 1);
    expect(pan?.shake).toBeLessThan(0.15);
    expect(bars?.direction).toBe('still');
    expect(analysis.wipes).toHaveLength(1);
    expect(analysis.wipes[0]?.from).toBe(140);
    expect(analysis.wipes[0]?.to).toBe(148);
    // Key frames are inside the middle half of their shots.
    for (const shot of analysis.shots) {
      expect(shot.keyFrame).toBeGreaterThanOrEqual(shot.from + (shot.to - shot.from) / 4 - 1);
      expect(shot.keyFrame).toBeLessThan(shot.to - (shot.to - shot.from) / 4 + 1);
    }
  }, 60_000);

  it('describes each shot from its key frame (stand-in Claude), as small JPEGs', async () => {
    const video = info.video;
    if (video === null) {
      throw new Error('no video');
    }
    const output = join(temp, 'shots-for-describe.json');
    const analysed = await analyseShots({
      ffmpeg: tools.ffmpeg,
      path: clip,
      video,
      durationUs: info.durationUs,
      output,
      meter: directFrameMeter(),
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });
    if (!analysed.ok) {
      throw new Error(analysed.error.message);
    }
    let sentImages = 0;
    const stand = fakeClaudeClient();
    const described = await describeShots({
      ffmpeg: tools.ffmpeg,
      path: clip,
      clipName: 'shots.mp4',
      video,
      analysis: analysed.value,
      client: {
        messages: (body, signal) => {
          const json = JSON.stringify(body);
          sentImages += (json.match(/"type":"image"/g) ?? []).length;
          // Every image is a real JPEG.
          for (const match of json.matchAll(/"data":"([^"]+)"/g)) {
            expect(
              Buffer.from(match[1] ?? '', 'base64')
                .subarray(0, 2)
                .toString('hex'),
            ).toBe('ffd8');
          }
          return stand.messages(body, signal);
        },
      },
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });
    expect(described.ok && described.value).toEqual([
      { shot: 0, text: 'test description of shot 0' },
      { shot: 1, text: 'test description of shot 1' },
      { shot: 2, text: 'test description of shot 2' },
    ]);
    expect(sentImages).toBe(3);
  }, 60_000);

  it('puts the key-frame sheet beside the analysis, finished or in progress', () => {
    expect(shotSheetPath('cache/shots/abc.json')).toBe('cache/shots/abc.jpg');
    expect(shotSheetPath('cache/shots/abc.partial.json')).toBe('cache/shots/abc.jpg');
  });
});
