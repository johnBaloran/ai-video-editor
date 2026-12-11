import { makeMasks } from '../../src/main/media/mask-job';
import { redIsPerson } from '../../src/main/media/red-key-masks';
import { prepareMaskVideos, pruneMaskVideos } from '../../src/main/export/mask-video';
import { DEFAULT_PERSON } from '../../src/shared/masks/person';
import type { PersonParams } from '../../src/shared/masks/person';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { writeTextFrames } from '../../src/main/export/export-service';
import { renderChunked } from '../../src/main/export/chunked';
import type { RunStep } from '../../src/main/export/chunked';
import { buildExportGraph } from '../../src/main/export/graph';
import type { ExportMedia } from '../../src/main/export/graph';
import type { MediaTools } from '../../src/main/media/media-service';
import { normaliseProbe, runFfprobe } from '../../src/main/media/probe';
import { toFrames } from '../../src/shared/brand';
import { applyLut, compileLut, NEUTRAL_COLOUR } from '../../src/shared/colour/grade';
import { appError } from '../../src/shared/errors';
import { err, ok } from '../../src/shared/result';
import type { ExportSettings } from '../../src/shared/export/settings';
import type { Clip, SequenceTimeline, Track } from '../../src/shared/model/timeline';
import { NEUTRAL_AUDIO } from '../../src/shared/model/timeline';
import { mediaFacts } from '../../src/shared/timeline/media-facts';
import { DEFAULT_TEXT_STYLE } from '../../src/shared/text/styles';
import { requireTools } from '../support/media-fixtures';

let tools: MediaTools;
let temp: string;
const media = new Map<string, ExportMedia>();

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const SEQ = uuid(1);
const V1 = uuid(2);
const V2 = uuid(3);
const A1 = uuid(4);
const RED = uuid(10);
const BLUE = uuid(11);
const PATTERN = uuid(12);
const STICKER = uuid(13);
const TAN = uuid(14);

const ffmpeg = (args: string[]): Buffer =>
  execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args]);

async function addMedia(id: string, path: string): Promise<void> {
  const raw = await runFfprobe(tools.ffprobe, path);
  if (!raw.ok) {
    throw new Error(raw.error.message);
  }
  const probed = normaliseProbe(raw.value);
  if (!probed.ok) {
    throw new Error(probed.error.message);
  }
  const facts = mediaFacts(id, probed.value.info, 'footage');
  if (facts === undefined) {
    throw new Error('no facts');
  }
  media.set(id, { path, denoisedPath: null, info: probed.value.info, facts });
}

beforeAll(async () => {
  tools = await requireTools();
  temp = mkdtempSync(join(tmpdir(), 'ave-export-'));
  const solid = (colour: string, path: string): void => {
    ffmpeg([
      ...['-f', 'lavfi', '-i', `color=c=${colour}:s=320x180:r=30:d=4`],
      ...['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:d=4'],
      ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', path],
    ]);
  };
  solid('red', join(temp, 'red.mp4'));
  solid('blue', join(temp, 'blue.mp4'));
  solid('0x8A6A4A', join(temp, 'tan.mp4'));
  ffmpeg([
    ...['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=4'],
    ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(temp, 'pattern.mp4')],
  ]);
  ffmpeg([
    ...['-f', 'lavfi', '-i', 'color=c=white:s=320x180,format=rgba'],
    ...['-vf', "geq=r='255':g='255':b='255':a='if(lt(X,W/2),255,0)'", '-frames:v', '1', '-y'],
    join(temp, 'sticker.png'),
  ]);
  await addMedia(RED, join(temp, 'red.mp4'));
  await addMedia(BLUE, join(temp, 'blue.mp4'));
  await addMedia(PATTERN, join(temp, 'pattern.mp4'));
  await addMedia(STICKER, join(temp, 'sticker.png'));
  await addMedia(TAN, join(temp, 'tan.mp4'));
}, 60_000);
afterAll(() => {
  rmSync(temp, { recursive: true, force: true });
});

function track(id: string, kind: 'video' | 'audio', index: number, name: string): Track {
  return { id, sequenceId: SEQ, kind, index, name, locked: false, hidden: false, muted: false };
}

function sequence(clips: Clip[], size = { width: 320, height: 180 }): SequenceTimeline {
  return {
    sequence: {
      id: SEQ,
      name: 'Export',
      width: size.width,
      height: size.height,
      frameRate: { num: 30, den: 1 },
      sampleRate: 48_000,
      createdAt: '2026-12-10T00:00:00.000Z',
    },
    tracks: [track(V1, 'video', 0, 'V1'), track(V2, 'video', 1, 'V2'), track(A1, 'audio', 0, 'A1')],
    clips,
    markers: [],
    texts: [],
  };
}

let clipIds = 100;
function clip(
  mediaId: string,
  trackId: string,
  start: number,
  duration: number,
  extra: Partial<Clip> = {},
): Clip {
  return {
    id: uuid(clipIds++),
    trackId,
    mediaId,
    start: toFrames(start),
    duration: toFrames(duration),
    sourceIn: toFrames(extra.sourceIn ?? 30),
    linkId: null,
    ...extra,
  };
}

/** Renders a timeline (software encoder, so results don't depend on the machine). */
function render(
  state: SequenceTimeline,
  name: string,
  masks?: ReadonlyMap<string, string>,
): string {
  const output = join(temp, `${name}.mp4`);
  const lutDir = join(temp, `${name}-luts`);
  const settings: ExportSettings = {
    width: state.sequence.width,
    height: state.sequence.height,
    frameRate: state.sequence.frameRate,
    videoCodec: 'h264',
    videoMbps: 8,
    audioKbps: 192,
    sampleRate: 48_000,
    container: 'mp4',
  };
  const graph = buildExportGraph({
    sequence: state,
    media,
    settings,
    output,
    lutDir,
    encoder: 'software',
    ...(masks === undefined ? {} : { masks }),
  });
  for (const file of graph.files) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.content);
  }
  execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', ...graph.args]);
  return output;
}

/** Mean RGB over a region (fractions of the frame) of the frame at `frame`. */
function sample(
  path: string,
  frame: number,
  region = { x0: 0.3, x1: 0.7, y0: 0.3, y1: 0.7 },
): number[] {
  const probe = execFileSync(tools.ffprobe, [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height',
    '-of',
    'csv=p=0',
    path,
  ])
    .toString()
    .trim();
  const [w = 0, h = 0] = probe.split(',').map(Number);
  const raw = ffmpeg([
    '-i',
    path,
    '-vf',
    `select=eq(n\\,${String(frame)})`,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-',
  ]);
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = Math.floor(h * region.y0); y < Math.floor(h * region.y1); y += 2) {
    for (let x = Math.floor(w * region.x0); x < Math.floor(w * region.x1); x += 2) {
      const at = (y * w + x) * 3;
      sum[0] = (sum[0] ?? 0) + (raw[at] ?? 0);
      sum[1] = (sum[1] ?? 0) + (raw[at + 1] ?? 0);
      sum[2] = (sum[2] ?? 0) + (raw[at + 2] ?? 0);
      n++;
    }
  }
  return sum.map((v) => v / Math.max(1, n));
}

const duration = (path: string, stream: 'v' | 'a'): number =>
  Number(
    execFileSync(tools.ffprobe, [
      '-v',
      'error',
      '-select_streams',
      `${stream}:0`,
      '-show_entries',
      'stream=duration',
      '-of',
      'csv=p=0',
      path,
    ])
      .toString()
      .trim(),
  );

describe('export through FFmpeg', () => {
  it('cuts: red then blue, the right length, with sound', () => {
    const out = render(
      sequence([clip(RED, V1, 0, 30), clip(BLUE, V1, 30, 30), clip(RED, A1, 0, 60)]),
      'cuts',
    );
    expect(duration(out, 'v')).toBeCloseTo(2, 1);
    expect(duration(out, 'a')).toBeCloseTo(2, 1);
    const [r0, , b0] = sample(out, 10);
    expect(r0).toBeGreaterThan(200);
    expect(b0).toBeLessThan(40);
    const [r1, , b1] = sample(out, 45);
    expect(b1).toBeGreaterThan(200);
    expect(r1).toBeLessThan(40);
  }, 60_000);

  it('grades with the same LUT as the preview (frame parity)', () => {
    const colour = { ...NEUTRAL_COLOUR, temperature: 60, exposure: 0.4, saturation: -20 };
    // A solid mid-tone, so the grade of the average is the average of the grade.
    const out = render(sequence([clip(TAN, V1, 0, 30, { colour })]), 'grade');
    const plain = render(sequence([clip(TAN, V1, 0, 30)]), 'plain');
    const lut = compileLut(colour);
    const graded = sample(out, 15);
    const [r = 0, g = 0, b = 0] = sample(plain, 15).map((v) => v / 255);
    const expected = applyLut(lut, [r, g, b]);
    graded.forEach((v, i) => {
      expect(Math.abs(v - (expected[i] ?? 0) * 255)).toBeLessThan(8);
    });
  }, 60_000);

  it('transitions look like the preview: dissolve, dip to white, block reveal', () => {
    // Red [0,40) source 30…; blue [40,80) with a 20-frame transition centred on the cut.
    const run = (kind: 'dissolve' | 'dipWhite' | 'blocks'): string =>
      render(
        sequence([
          clip(RED, V1, 0, 40),
          clip(BLUE, V1, 40, 40, { transition: { kind, duration: toFrames(20) } }),
        ]),
        `t-${kind}`,
      );
    const dissolve = sample(run('dissolve'), 40);
    expect(Math.abs((dissolve[0] ?? 0) - (dissolve[2] ?? 0))).toBeLessThan(60); // halfway mix
    expect(dissolve[0]).toBeGreaterThan(70);
    const white = sample(run('dipWhite'), 40);
    expect(Math.min(...white)).toBeGreaterThan(215);
    // Blocks: about half revealed — some red blocks and some blue in the frame.
    const blocks = run('blocks');
    const whole = { x0: 0, x1: 1, y0: 0, y1: 1 };
    const [r = 0, , b = 0] = sample(blocks, 40, whole);
    expect(r).toBeGreaterThan(60);
    expect(b).toBeGreaterThan(60);
    // Outside the transition: plain red, then plain blue; total length unchanged.
    expect(sample(blocks, 5)[0]).toBeGreaterThan(200);
    expect(sample(blocks, 75)[2]).toBeGreaterThan(200);
    expect(duration(blocks, 'v')).toBeCloseTo(80 / 30, 1);
  }, 120_000);

  it('stacks tracks with opacity, and a transparent PNG over video', () => {
    const half = render(
      sequence([clip(RED, V1, 0, 30), clip(BLUE, V2, 0, 30, { opacity: 0.5 })]),
      'opacity',
    );
    const [r = 0, , b = 0] = sample(half, 15);
    expect(Math.abs(r - b)).toBeLessThan(40);
    expect(r).toBeGreaterThan(80);
    const sticker = render(
      sequence([clip(BLUE, V1, 0, 30), clip(STICKER, V2, 0, 30, { sourceIn: toFrames(0) })]),
      'sticker',
    );
    const left = sample(sticker, 10, { x0: 0.1, x1: 0.4, y0: 0.3, y1: 0.7 });
    const right = sample(sticker, 10, { x0: 0.6, x1: 0.9, y0: 0.3, y1: 0.7 });
    expect(Math.min(...left)).toBeGreaterThan(230); // the sticker's white half
    expect(right[2]).toBeGreaterThan(200); // the video through its transparent half
    expect(right[0]).toBeLessThan(40);
  }, 60_000);

  it('fills a 9:16 frame with landscape footage', () => {
    const fitted = render(sequence([clip(PATTERN, V1, 0, 15)], { width: 180, height: 320 }), 'fit');
    const filled = render(
      sequence([clip(PATTERN, V1, 0, 15, { transform: { scale: 3.1605, x: 0, y: 0 } })], {
        width: 180,
        height: 320,
      }),
      'fill',
    );
    const top = { x0: 0.1, x1: 0.9, y0: 0.02, y1: 0.12 };
    expect(Math.max(...sample(fitted, 5, top))).toBeLessThan(10);
    expect(Math.max(...sample(filled, 5, top))).toBeGreaterThan(40);
  }, 60_000);

  it('plays a 2× clip in half the time, and flashes white at an effect', () => {
    const fast = render(
      sequence([
        clip(RED, V1, 0, 30, {
          speed: { ease: 'linear', keys: [{ frame: toFrames(0), speed: 2 }] },
          effects: [{ kind: 'flash', at: toFrames(0), duration: toFrames(8), amount: 1 }],
        }),
      ]),
      'fast',
    );
    expect(duration(fast, 'v')).toBeCloseTo(1, 1);
    expect(Math.min(...sample(fast, 0))).toBeGreaterThan(200); // washed white
    expect(sample(fast, 20)[1]).toBeLessThan(40); // red again
  }, 60_000);

  it('applies a sound clip’s level', () => {
    const level = (path: string): number => {
      const result = execFileSync('/bin/sh', [
        '-c',
        `"${tools.ffmpeg}" -hide_banner -i "${path}" -vn -af volumedetect -f null - 2>&1 | grep mean_volume`,
      ]).toString();
      return Number(/mean_volume: (-?[\d.]+)/.exec(result)?.[1]);
    };
    const normal = render(sequence([clip(RED, V1, 0, 30), clip(RED, A1, 0, 30)]), 'loud');
    const quieter = render(
      sequence([
        clip(RED, V1, 0, 30),
        clip(RED, A1, 0, 30, { audio: { ...NEUTRAL_AUDIO, gainDb: -6 } }),
      ]),
      'quiet',
    );
    expect(level(normal) - level(quieter)).toBeCloseTo(6, 0);
  }, 60_000);

  it('renders the moving effects, a speed ramp, a zoom transition and the sound mix', () => {
    const A2 = uuid(5);
    const state = sequence([
      clip(PATTERN, V1, 0, 40, {
        effects: [
          { kind: 'zoomPunch', at: toFrames(0), duration: toFrames(10), amount: 1 },
          { kind: 'shake', at: toFrames(12), duration: toFrames(15), amount: 1 },
          { kind: 'blurIn', at: toFrames(28), duration: toFrames(10), amount: 1 },
        ],
      }),
      clip(RED, V1, 40, 40, {
        transition: { kind: 'zoom', duration: toFrames(10) },
        speed: {
          ease: 'smooth',
          keys: [
            { frame: toFrames(0), speed: 0.5 },
            { frame: toFrames(40), speed: 1.5 },
          ],
        },
      }),
      clip(RED, A1, 0, 40, {
        audio: {
          ...NEUTRAL_AUDIO,
          fadeIn: toFrames(10),
          keys: [
            { frame: toFrames(0), gainDb: 0 },
            { frame: toFrames(30), gainDb: -12 },
          ],
          eq: { low: 3, mid: -2, high: 4 },
          duckDb: 10,
        },
      }),
      clip(BLUE, A1, 40, 40, { transition: { kind: 'crossfade', duration: toFrames(10) } }),
      clip(BLUE, A2, 0, 60),
    ]);
    const out = render(
      { ...state, tracks: [...state.tracks, track(A2, 'audio', 1, 'A2')] },
      'everything',
    );
    expect(duration(out, 'v')).toBeCloseTo(80 / 30, 1);
    expect(duration(out, 'a')).toBeCloseTo(80 / 30, 1);
    // Mid-zoom the picture is still there (not black), and red afterwards.
    expect(Math.max(...sample(out, 38))).toBeGreaterThan(40);
    expect(sample(out, 70)[0]).toBeGreaterThan(180);
  }, 120_000);

  it('lays app-drawn text frames over the video at the right times', () => {
    const square = (colour: string): Uint8Array<ArrayBuffer> => {
      const png = execFileSync(tools.ffmpeg, [
        ...['-hide_banner', '-loglevel', 'error', '-f', 'lavfi'],
        ...['-i', `color=c=${colour}:s=320x180,format=rgba`, '-frames:v', '1'],
        ...['-f', 'image2pipe', '-vcodec', 'png', '-'],
      ]);
      return new Uint8Array(png);
    };
    const item = {
      id: uuid(700),
      sequenceId: SEQ,
      trackId: V2,
      start: toFrames(10),
      duration: toFrames(30),
      content: 'Hi',
      style: DEFAULT_TEXT_STYLE,
      animation: { in: 'none' as const, out: 'none' as const, frames: toFrames(5) },
      corners: null,
    };
    const state = { ...sequence([clip(BLUE, V1, 0, 60)]), texts: [item] };
    const lists = writeTextFrames(
      join(temp, 'text-frames'),
      [item],
      [{ id: item.id, frames: [0, 15], pngs: [square('red'), square('lime')] }],
      30,
    );
    const output = join(temp, 'text.mp4');
    const graph = buildExportGraph({
      sequence: state,
      media,
      settings: {
        width: 320,
        height: 180,
        frameRate: { num: 30, den: 1 },
        videoCodec: 'h264',
        videoMbps: 8,
        audioKbps: 192,
        sampleRate: 48_000,
        container: 'mp4',
      },
      output,
      lutDir: join(temp, 'text-luts'),
      encoder: 'software',
      texts: lists,
    });
    execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', ...graph.args]);
    expect(sample(output, 5)[2]).toBeGreaterThan(200); // before the text: blue video
    expect(sample(output, 20)[0]).toBeGreaterThan(200); // first picture: red
    expect(sample(output, 32)[1]).toBeGreaterThan(200); // from item frame 15: green
    expect(sample(output, 45)[2]).toBeGreaterThan(200); // after it: blue again
  }, 60_000);
});

describe('person masks in export', () => {
  const BLOCK = uuid(15);
  let masks: Map<string, string>;
  const person = (extra: Partial<PersonParams>): PersonParams => ({ ...DEFAULT_PERSON, ...extra });

  /** Mask videos for these clips (the red block is the "person"). */
  async function prepare(clips: readonly Clip[]): Promise<Map<string, string>> {
    const prepared = await prepareMaskVideos({
      ffmpeg: tools.ffmpeg,
      sequence: sequence([...clips]),
      maskFiles: new Map([[BLOCK, { path: join(temp, 'block.mask'), version: '1' }]]),
      cacheDir: join(temp, 'export-masks'),
      signal: new AbortController().signal,
    });
    if (!prepared.ok) {
      throw new Error(prepared.error.message);
    }
    return prepared.value;
  }

  beforeAll(async () => {
    // 320×180, 30 fps: a red block over x 96–224, y 36–144 on blue.
    const path = join(temp, 'block.mp4');
    ffmpeg([
      ...['-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=30:d=4'],
      ...['-vf', 'drawbox=x=96:y=36:w=128:h=108:color=red:t=fill'],
      ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '10', '-y', path],
    ]);
    await addMedia(BLOCK, path);
    const video = media.get(BLOCK)?.info.video;
    if (video === undefined || video === null) {
      throw new Error('no video');
    }
    const made = await makeMasks({
      ffmpeg: tools.ffmpeg,
      path,
      video,
      durationUs: media.get(BLOCK)?.info.durationUs ?? 0,
      output: join(temp, 'block.mask'),
      signal: new AbortController().signal,
      onProgress: () => undefined,
      segment: redIsPerson,
    });
    if (!made.ok) {
      throw new Error(made.error.message);
    }
    masks = new Map();
  }, 60_000);

  const isRed = ([r = 0, g = 0, b = 0]: number[]): boolean => r > 180 && g < 70 && b < 70;
  const isWhite = (rgb: number[]): boolean => rgb.every((v) => v > 225);
  const isTan = ([r = 0, g = 0, b = 0]: number[]): boolean =>
    Math.abs(r - 0x8a) < 20 && Math.abs(g - 0x6a) < 20 && Math.abs(b - 0x4a) < 20;
  const middle = { x0: 0.42, x1: 0.58, y0: 0.4, y1: 0.6 };
  const corner = { x0: 0.02, x1: 0.15, y0: 0.05, y1: 0.2 };

  it('keeps the person in front of the track above', async () => {
    const clips = [
      clip(BLOCK, V1, 0, 30, { person: person({ front: true, soften: 0 }) }),
      clip(TAN, V2, 0, 30),
    ];
    masks = await prepare(clips);
    const out = render(sequence(clips), 'person-front', masks);
    expect(isRed(sample(out, 10, middle))).toBe(true);
    expect(isTan(sample(out, 10, corner))).toBe(true);
    // Without the mask videos the tan clip covers everything.
    expect(isTan(sample(render(sequence(clips), 'person-none'), 10, middle))).toBe(true);
  }, 60_000);

  it('fills a silhouette, with the same edge as the preview, and hides fixed frames exactly', async () => {
    // Shrunk by 6 mask pixels (the mask is 320×180 here, one mask pixel per frame pixel); the
    // first 15 frames of the clip (source 30–44) hidden.
    const settings = person({
      fill: 'white',
      soften: 0,
      grow: -6,
      fixes: [{ from: 30, to: 44, action: 'hide' }],
    });
    const clips = [clip(BLOCK, V1, 0, 40, { person: settings })];
    masks = await prepare(clips);
    const out = render(sequence(clips), 'person-fill', masks);
    expect(isWhite(sample(out, 20, middle))).toBe(true);
    expect(isRed(sample(out, 14, middle))).toBe(true);
    expect(isWhite(sample(out, 15, middle))).toBe(true);
    // The shrunk edge: red just inside the block, white past the shrink.
    const rim = { x0: 98 / 320, x1: 101 / 320, y0: 0.4, y1: 0.6 };
    const inside = { x0: 106 / 320, x1: 112 / 320, y0: 0.4, y1: 0.6 };
    expect(isRed(sample(out, 20, rim))).toBe(true);
    expect(isWhite(sample(out, 20, inside))).toBe(true);
    expect(sample(out, 20, corner)[2]).toBeGreaterThan(180); // blue background untouched
  }, 60_000);
});

describe('mask video cache', () => {
  it('keeps the newest mask videos and never one in use', () => {
    const dir = join(temp, 'mask-prune');
    mkdirSync(dir, { recursive: true });
    const paths = Array.from({ length: 30 }, (_, i) =>
      join(dir, `${String(i).padStart(2, '0')}.mkv`),
    );
    paths.forEach((path, i) => {
      writeFileSync(path, 'x');
      const at = new Date(Date.UTC(2026, 0, 1, 0, 0, i));
      utimesSync(path, at, at);
    });
    const oldest = paths[0] ?? '';
    pruneMaskVideos(dir, new Set([oldest]));
    const left = readdirSync(dir).sort();
    expect(left).toHaveLength(24);
    expect(left).toContain('00.mkv'); // in use, though oldest
    expect(left).toContain('29.mkv'); // newest
    expect(left).not.toContain('06.mkv');
  });
});

describe('chunked export with a render cache', () => {
  const settings: ExportSettings = {
    width: 320,
    height: 180,
    frameRate: { num: 30, den: 1 },
    videoCodec: 'h264',
    videoMbps: 8,
    audioKbps: 192,
    sampleRate: 48_000,
    container: 'mp4',
  };
  const run: RunStep = (args) => {
    try {
      execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args]);
      return Promise.resolve(ok(undefined));
    } catch (caught) {
      return Promise.resolve(
        err(appError('INTERNAL', caught instanceof Error ? caught.message : 'failed')),
      );
    }
  };
  /** Built when used: the media map is only filled once the clips have been generated. */
  const fingerprinted = (): Map<string, ExportMedia & { fingerprint: string }> =>
    new Map([...media].map(([id, m]) => [id, { ...m, fingerprint: `${id}:1` }] as const));
  // Ten seconds: red, then the pattern from frame 110 with a dissolve across ~120, then blue.
  const timeline = (blueColour = NEUTRAL_COLOUR): SequenceTimeline =>
    sequence([
      clip(RED, V1, 0, 110),
      clip(PATTERN, V1, 110, 100, {
        sourceIn: toFrames(10),
        transition: { kind: 'dissolve', duration: toFrames(20) },
        // A flash straddling the 4-second mark: the chunk cut moves past it.
        effects: [{ kind: 'flash' as const, at: toFrames(5), duration: toFrames(10), amount: 1 }],
      }),
      clip(BLUE, V1, 210, 90, { colour: blueColour }),
      clip(RED, A1, 0, 300),
    ]);

  it('matches a whole render, reuses every chunk again, and re-renders only what changed', async () => {
    const cacheDir = join(temp, 'render-cache');
    const chunked = async (state: SequenceTimeline, name: string) =>
      renderChunked({
        sequence: state,
        media: fingerprinted(),
        settings,
        output: join(temp, `${name}.mp4`),
        cacheDir,
        workDir: join(temp, `${name}-work`),
        texts: new Map(),
        run,
        onProgress: () => undefined,
      });
    const first = await chunked(timeline(), 'chunked-1');
    expect(first.ok && first.value.rendered).toBe(3);
    const whole = render(timeline(), 'whole');
    const out = join(temp, 'chunked-1.mp4');
    expect(duration(out, 'v')).toBeCloseTo(10, 1);
    expect(duration(out, 'a')).toBeCloseTo(10, 1);
    for (const frame of [5, 100, 118, 125, 200, 250, 299]) {
      const a = sample(out, frame);
      const b = sample(whole, frame);
      a.forEach((v, i) => {
        expect(Math.abs(v - (b[i] ?? 0)), `frame ${String(frame)}`).toBeLessThan(6);
      });
    }
    const again = await chunked(timeline(), 'chunked-2');
    expect(again.ok && again.value).toEqual({ rendered: 0, reused: 3 });
    // Grading the blue clip (frames 210–300) changes only the two chunks it appears in.
    const graded = await chunked(timeline({ ...NEUTRAL_COLOUR, exposure: -1 }), 'chunked-3');
    expect(graded.ok && graded.value).toEqual({ rendered: 2, reused: 1 });
  }, 180_000);
});
