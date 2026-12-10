import { describe, expect, it } from 'vitest';

import {
  AUDIO_KEYS,
  buildProfile,
  contactSheetArgs,
  detectCuts,
  MetadataParser,
  VIDEO_KEYS,
} from '../../src/main/media/analyse';
import type { FrameRecord } from '../../src/main/media/analyse';

const FPS = { num: 25, den: 1 };

/** Frames at 25 fps with the given luma; `cutAt` frames carry a scene-change marker. */
function frames(
  spec: readonly { count: number; y: number; u?: number; v?: number }[],
): FrameRecord[] {
  const out: FrameRecord[] = [];
  let n = 0;
  spec.forEach((shot, index) => {
    for (let i = 0; i < shot.count; i++) {
      const values = new Map<string, number>([
        ['lavfi.signalstats.YAVG', shot.y],
        ['lavfi.signalstats.UAVG', shot.u ?? 128],
        ['lavfi.signalstats.VAVG', shot.v ?? 128],
        ['lavfi.signalstats.SATAVG', 0],
        // A cut scores high against a quiet baseline.
        ['lavfi.scd.score', i === 0 && index > 0 ? 40 : 0.3],
      ]);
      out.push({ time: n / 25, values });
      n++;
    }
  });
  return out;
}

describe('MetadataParser', () => {
  it('parses frames and kept keys across arbitrary chunk boundaries', () => {
    const text = [
      'frame:0    pts:0       pts_time:0',
      'lavfi.signalstats.YAVG=120.5',
      'lavfi.signalstats.HUEMED=3',
      'frame:1    pts:512     pts_time:0.04',
      'lavfi.scd.score=55.2',
      'lavfi.signalstats.YAVG=40',
      '',
    ].join('\n');
    const parser = new MetadataParser(VIDEO_KEYS);
    for (let i = 0; i < text.length; i += 7) {
      parser.push(text.slice(i, i + 7));
    }
    const records = parser.finish();
    expect(records.map((r) => [r.time, Object.fromEntries(r.values)])).toEqual([
      [0, { 'lavfi.signalstats.YAVG': 120.5 }],
      [0.04, { 'lavfi.scd.score': 55.2, 'lavfi.signalstats.YAVG': 40 }],
    ]);
  });
});

describe('detectCuts', () => {
  const series = (scores: readonly number[]): { frame: number; score: number }[] =>
    scores.map((score, frame) => ({ frame, score }));

  it('finds subtle cuts between similar shots (scores far above their neighbourhood)', () => {
    const scores = Array.from({ length: 150 }, () => 0.2);
    scores[40] = 9.3;
    scores[70] = 8;
    scores[120] = 7.9;
    expect(detectCuts(series(scores))).toEqual([40, 70, 120]);
  });

  it('ignores steady motion (high scores everywhere) and tiny blips', () => {
    expect(detectCuts(series(Array.from({ length: 60 }, (_, i) => 4 + (i % 3))))).toEqual([]);
    const blips = Array.from({ length: 60 }, () => 0.1);
    blips[30] = 2; // big relative jump, but too small to be a cut
    expect(detectCuts(series(blips))).toEqual([]);
  });

  it('merges cuts closer than three frames, keeping the stronger', () => {
    const scores = Array.from({ length: 60 }, () => 0.2);
    scores[20] = 12;
    scores[21] = 30;
    expect(detectCuts(series(scores))).toEqual([21]);
  });
});

describe('buildProfile', () => {
  it('splits shots at cuts and measures pacing and colour', () => {
    const profile = buildProfile({
      frameRate: FPS,
      width: 1080,
      height: 1920,
      // red-ish 20 frames, black 30 frames, white 50 frames
      video: frames([
        { count: 20, y: 81, u: 90, v: 240 },
        { count: 30, y: 16 },
        { count: 50, y: 235 },
      ]),
      audio: null,
      analysedAt: '2026-12-09T12:00:00.000Z',
    });
    expect(profile.durationFrames).toBe(100);
    expect(profile.shots.map((s) => [s.start, s.duration])).toEqual([
      [0, 20],
      [20, 30],
      [50, 50],
    ]);
    expect(profile.shots[1]?.brightness).toBe(0);
    expect(profile.shots[2]?.brightness).toBe(1);
    const red = profile.shots[0]?.colour;
    expect(red?.r).toBeGreaterThan(0.9);
    expect(red?.g).toBeLessThan(0.1);
    expect(profile.pacing).toEqual({
      shotCount: 3,
      meanSeconds: 1.333,
      medianSeconds: 1.2,
      minSeconds: 0.8,
      maxSeconds: 2,
      cutsPerMinute: 30,
    });
    expect(profile.audio).toBeNull();
    // Motion averages the change score inside each shot (its first frame is the cut): 0.3 here.
    expect(profile.shots.map((s) => s.motion)).toEqual([0.3, 0.3, 0.3]);
  });

  it('is a single shot when nothing cuts', () => {
    const profile = buildProfile({
      frameRate: FPS,
      width: 16,
      height: 16,
      video: frames([{ count: 10, y: 100 }]),
      audio: null,
      analysedAt: '2026-12-09T12:00:00.000Z',
    });
    expect(profile.shots).toHaveLength(1);
    expect(profile.pacing.cutsPerMinute).toBe(0);
  });

  it('collects silences (one running to the end) and integrated loudness', () => {
    const audio = (time: number, values: Record<string, number>): FrameRecord => ({
      time,
      values: new Map(Object.entries(values)),
    });
    const profile = buildProfile({
      frameRate: FPS,
      width: 16,
      height: 16,
      video: frames([{ count: 100, y: 100 }]),
      audio: [
        // As FFmpeg prints it: the end and duration, without the start.
        audio(2, { 'lavfi.silence_end': 2, 'lavfi.silence_duration': 1, 'lavfi.r128.I': -20 }),
        audio(3.5, { 'lavfi.silence_start': 3.5, 'lavfi.r128.I': -18.26 }),
      ],
      analysedAt: '2026-12-09T12:00:00.000Z',
    });
    expect(profile.audio).toEqual({
      loudnessLufs: -18.3,
      silences: [
        { start: 25, end: 50 },
        { start: 88, end: 100 },
      ],
      audibleRatio: 0.63,
    });
  });

  it('treats the ebur128 floor (-70 LUFS) as unmeasurable', () => {
    const profile = buildProfile({
      frameRate: FPS,
      width: 16,
      height: 16,
      video: frames([{ count: 10, y: 100 }]),
      audio: [{ time: 0, values: new Map([['lavfi.r128.I', -70]]) }],
      analysedAt: '2026-12-09T12:00:00.000Z',
    });
    expect(profile.audio?.loudnessLufs).toBeNull();
  });
});

describe('contact sheet', () => {
  it('selects each shot frame and tiles up to 8 across', () => {
    const args = contactSheetArgs('/r/reel.mp4', '/p/cache/analysis/x.jpg', [10, 35, 57]);
    expect(args.join(' ')).toContain("select='eq(n\\,10)+eq(n\\,35)+eq(n\\,57)'");
    expect(args.join(' ')).toContain('tile=3x1');
    const many = contactSheetArgs(
      '/r/reel.mp4',
      '/o.jpg',
      Array.from({ length: 100 }, (_, i) => i),
    );
    expect(many.join(' ')).toContain('tile=8x6');
  });

  it('only ever reads the source', () => {
    const args = contactSheetArgs('/r/reel.mp4', '/o.jpg', [1]);
    expect(args[args.indexOf('/r/reel.mp4') - 1]).toBe('-i');
    expect(args.at(-1)).toBe('/o.jpg');
    expect(AUDIO_KEYS.has('lavfi.r128.I')).toBe(true);
  });
});
