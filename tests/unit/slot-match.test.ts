import { describe, expect, it } from 'vitest';

import { matchSlots, wantedCamera } from '../../src/shared/analysis/slot-match';
import type { Footage } from '../../src/shared/analysis/slot-match';
import type { Shot } from '../../src/shared/analysis/shots';

const RATE = { num: 30, den: 1 };
const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const shot = (from: number, to: number, extra: Partial<Shot> = {}): Shot => ({
  from,
  to,
  keyFrame: from,
  brightness: 120,
  sharpness: 0.8,
  shake: 0.05,
  direction: 'still',
  speed: 0,
  motionPeak: null,
  ...extra,
});
const footage = (
  id: number,
  shots: Shot[],
  words: Record<number, string> = {},
  favourite = false,
): Footage => ({
  mediaId: uuid(id),
  favourite,
  analysis: { version: 1, rate: RATE, frames: shots.at(-1)?.to ?? 0, shots, wipes: [] },
  words: new Map(Object.entries(words).map(([from, text]) => [Number(from), text])),
});

describe('matching footage to recipe slots', () => {
  it('reads the camera a slot asks for from its note', () => {
    expect(wantedCamera('2 · overhead · steady — tripod or a still hold')).toBe('steady');
    expect(wantedCamera('3 · walk in · slow movement')).toBe('slow');
    expect(wantedCamera('4 · fast movement')).toBe('fast');
    expect(wantedCamera('1 · wide')).toBeNull();
  });

  it('picks shots by what the note asks for and by camera, never reusing one', () => {
    const library = [
      footage(1, [shot(0, 90), shot(90, 180, { direction: 'left', speed: 0.3 })], {
        0: 'overhead of hands pouring coffee into a cup',
        90: 'walking along a beach at sunset',
      }),
      footage(2, [shot(0, 120)], { 0: 'close-up of a coffee grinder' }),
    ];
    const matches = matchSlots(
      [
        { duration: 60, note: '1 · the grinder · steady — tripod or a still hold' },
        { duration: 60, note: '2 · pour the coffee · steady — tripod or a still hold' },
        { duration: 60, note: '3 · sunset walk · fast movement' },
        { duration: 60, note: '4 · steady — tripod or a still hold' },
      ],
      library,
      RATE,
    );
    expect(matches.map((m) => (m === null ? null : [m.mediaId, m.shot.from]))).toEqual([
      [uuid(2), 0],
      [uuid(1), 0],
      [uuid(1), 90],
      null, // every shot is used once already
    ]);
    expect(matches[1]?.reasons.join(' ')).toMatch(/matches “pour, coffee”|matches “coffee, pour”/);
    // The slot is centred in its shot: 90-frame shot, 60-frame slot → starts 15 in.
    expect(matches[1]?.sourceIn).toBe(15);
  });

  it('prefers sharp, steady, favourite shots that are long enough and flow from the last one', () => {
    const library = [
      footage(1, [shot(0, 40)]), // too short for a 60-frame slot
      footage(2, [shot(0, 100, { shake: 0.8, sharpness: 0.3 })]),
      footage(3, [shot(0, 100)], {}, true),
    ];
    const [pick] = matchSlots([{ duration: 60, note: '1' }], library, RATE);
    expect(pick?.mediaId).toBe(uuid(3));
    expect(pick?.reasons).toContain('a favourite');

    // After a pan to the right, a shot moving the same way beats one moving the other way.
    const flow = matchSlots(
      [
        { duration: 30, note: '1 · slow movement' },
        { duration: 30, note: '2 · slow movement' },
      ],
      [
        footage(4, [shot(0, 60, { direction: 'right', speed: 0.1 })], { 0: 'first' }),
        footage(5, [shot(0, 60, { direction: 'left', speed: 0.1 })]),
        footage(6, [shot(0, 60, { direction: 'right', speed: 0.1 })]),
      ],
      RATE,
    );
    expect(flow.map((m) => m?.mediaId)).toEqual([uuid(4), uuid(6)]);
    expect(flow[1]?.reasons).toContain('flows from the shot before');
  });

  it('converts slot lengths between frame rates', () => {
    // A 30-frame slot at 30 fps needs 60 frames of 60 fps footage: a 50-frame shot is short.
    const sixty = {
      ...footage(7, [shot(0, 50), shot(50, 200)]),
      analysis: {
        version: 1 as const,
        rate: { num: 60, den: 1 },
        frames: 200,
        shots: [shot(0, 50), shot(50, 200)],
        wipes: [],
      },
    };
    const [pick] = matchSlots([{ duration: 30, note: '1' }], [sixty], RATE);
    expect(pick?.shot.from).toBe(50);
  });
});
