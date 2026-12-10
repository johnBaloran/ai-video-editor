import { describe, expect, it } from 'vitest';

import { toFrames } from '../../src/shared/brand';
import type { TextItem } from '../../src/shared/model/timeline';
import { changingFrames, cornersAt, textState } from '../../src/shared/text/animation';
import { parseSrt } from '../../src/shared/text/srt';
import { DEFAULT_TEXT_STYLE, TEXT_STYLES } from '../../src/shared/text/styles';
import { TextStyleSchema } from '../../src/shared/model/timeline';

const item = (changes: Partial<TextItem> = {}): TextItem => ({
  id: '00000000-0000-4000-8000-000000000001',
  sequenceId: '00000000-0000-4000-8000-000000000002',
  trackId: '00000000-0000-4000-8000-000000000003',
  start: toFrames(0),
  duration: toFrames(60),
  content: 'Hello there',
  style: DEFAULT_TEXT_STYLE,
  animation: { in: 'fade', out: 'fade', frames: toFrames(10) },
  corners: null,
  ...changes,
});

describe('text animation', () => {
  it('fades in and out, solid in between', () => {
    expect(textState(item(), 0).alpha).toBeLessThan(0.3);
    expect(textState(item(), 30).alpha).toBe(1);
    expect(textState(item(), 59).alpha).toBeLessThan(0.3);
  });

  it('types out letter by letter, slides up, and pops with a little overshoot', () => {
    const typed = item({ animation: { in: 'typewriter', out: 'none', frames: toFrames(11) } });
    expect(textState(typed, 0).letters).toBe(1);
    expect(textState(typed, 5).letters).toBe(6);
    expect(textState(typed, 40).letters).toBe(11);
    const slide = item({ animation: { in: 'slide', out: 'none', frames: toFrames(10) } });
    expect(textState(slide, 0).dy).toBeGreaterThan(0.03);
    expect(textState(slide, 20).dy).toBe(0);
    const pop = item({ animation: { in: 'pop', out: 'none', frames: toFrames(10) } });
    const scales = Array.from({ length: 10 }, (_, f) => textState(pop, f).scale);
    expect(Math.max(...scales)).toBeGreaterThan(1); // overshoot
    expect(textState(pop, 20).scale).toBe(1);
  });

  it('never lets animations take more than half a short item', () => {
    const short = item({
      duration: toFrames(6),
      animation: { in: 'fade', out: 'fade', frames: toFrames(30) },
    });
    expect(textState(short, 3).alpha).toBeGreaterThan(0.9);
  });

  it('interpolates corner-pin keyframes', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ] as const;
    const pinned = item({
      corners: [
        { frame: toFrames(0), corners: [square[0], square[1], square[2], square[3]] },
        {
          frame: toFrames(10),
          corners: [
            { x: 0.2, y: 0 },
            { x: 1.2, y: 0 },
            { x: 1.2, y: 1 },
            { x: 0.2, y: 1 },
          ],
        },
      ],
    });
    expect(cornersAt(pinned, 5)?.[0]).toEqual({ x: 0.1, y: 0 });
    expect(cornersAt(pinned, 50)?.[1]).toEqual({ x: 1.2, y: 0 });
    expect(cornersAt(item(), 5)).toBeNull();
    expect(changingFrames(pinned).size).toBe(60); // moving corners: every frame differs
    expect(
      changingFrames(item({ animation: { in: 'none', out: 'none', frames: toFrames(5) } })),
    ).toEqual(new Set([0]));
  });
});

describe('text styles and captions', () => {
  it('ships valid styles', () => {
    for (const preset of TEXT_STYLES) {
      expect(TextStyleSchema.safeParse(preset.style).success).toBe(true);
    }
  });

  it('reads .srt captions, sorted, without overlaps or formatting', () => {
    const parsed = parseSrt(
      [
        '2',
        '00:00:03,500 --> 00:00:06,000',
        'Second <i>line</i>',
        '',
        '1',
        '00:00:01,000 --> 00:00:04,000',
        'First line',
        'continues',
        '',
      ].join('\r\n'),
    );
    expect(parsed.ok && parsed.value).toEqual([
      { start: 1000, end: 3500, text: 'First line\ncontinues' },
      { start: 3500, end: 6000, text: 'Second line' },
    ]);
    expect(parseSrt('not captions').ok).toBe(false);
  });
});
