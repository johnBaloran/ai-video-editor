import type { AiDecision } from '../../src/main/app-store';
import { describe, expect, it } from 'vitest';

import { ProposalService } from '../../src/main/ai/proposals';
import type { Proposal, TranscriptFix } from '../../src/shared/ai/proposal';
import { toFrames } from '../../src/shared/brand';
import type { Clip, SequenceTimeline, Track } from '../../src/shared/model/timeline';
import { appError } from '../../src/shared/errors';
import { err, ok } from '../../src/shared/result';
import type { MediaFacts } from '../../src/shared/timeline/media-facts';

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const SEQ = uuid(1);
const OTHER_SEQ = uuid(9);
const V1 = uuid(2);
const VID = uuid(3);
const A = uuid(10);
const B = uuid(11);
const RECIPE = uuid(20);

const facts: MediaFacts = {
  id: VID,
  hasVideo: true,
  hasAudio: false,
  rate: { num: 25, den: 1 },
  length: toFrames(500),
  reference: false,
};
const track: Track = {
  id: V1,
  sequenceId: SEQ,
  kind: 'video',
  index: 0,
  name: 'V1',
  locked: false,
  hidden: false,
  muted: false,
};
const clip = (id: string, start: number): Clip => ({
  id,
  trackId: V1,
  mediaId: VID,
  start: toFrames(start),
  duration: toFrames(50),
  sourceIn: toFrames(0),
  linkId: null,
});
const sequence: SequenceTimeline = {
  sequence: {
    id: SEQ,
    name: 'Reel',
    width: 1080,
    height: 1920,
    frameRate: { num: 25, den: 1 },
    sampleRate: 48_000,
    createdAt: '2026-12-12T00:00:00.000Z',
  },
  tracks: [track],
  clips: [clip(A, 0), clip(B, 50)],
  markers: [],
  texts: [],
};

function service(): {
  proposals: ProposalService;
  applied: { command: unknown; label: string }[];
  notified: (readonly Proposal[])[];
  decisions: AiDecision[];
  fixes: TranscriptFix[];
} {
  const applied: { command: unknown; label: string }[] = [];
  const notified: (readonly Proposal[])[] = [];
  const decisions: AiDecision[] = [];
  const fixes: TranscriptFix[] = [];
  const proposals = new ProposalService({
    sequence: (id) => (id === SEQ ? sequence : null),
    media: () => (id) => (id === VID ? facts : undefined),
    clipName: (_seq, id) => (id === A ? 'beach.mp4' : id === B ? 'pour.mp4' : null),
    applyAi: (command, label) => {
      applied.push({ command, label });
      return Promise.resolve(ok(null));
    },
    onChanged: (list) => notified.push(list),
    onDecision: (made) => decisions.push(made),
    // Stand-in for the edit engine: one recipe exists.
    validate: (command) =>
      typeof command === 'object' &&
      command !== null &&
      'type' in command &&
      command.type === 'recipe.update' &&
      'recipeId' in command &&
      command.recipeId !== RECIPE
        ? err(appError('NOT_FOUND', 'That recipe no longer exists'))
        : ok(undefined),
    recipeName: (id) => (id === RECIPE ? 'Beach reel' : null),
    // Stand-in transcript: words 0–9 exist and read "w0 … w9"; word 5 was corrected by hand.
    checkFix: (fix) =>
      fix.start + fix.count > 10
        ? err(appError('VALIDATION', 'Those words aren’t in the transcript'))
        : fix.start <= 5 && fix.start + fix.count > 5
          ? err(appError('VALIDATION', 'The user corrected that sentence by hand — leave it'))
          : ok(null),
    applyFix: (fix) => {
      fixes.push(fix);
      return ok(null);
    },
  });
  return { proposals, applied, notified, decisions, fixes };
}

const trim = (clipId: string, delta: number): unknown => ({
  type: 'timeline.trim',
  sequenceId: SEQ,
  clipId,
  edge: 'end',
  delta,
  ripple: false,
});

describe('assistant proposals', () => {
  it('queues a checked proposal, saying what each change is and which clips it touches', () => {
    const { proposals, notified } = service();
    const result = proposals.propose({
      title: 'Tighten the opening',
      explanation: 'The first two shots linger.',
      items: [
        { command: trim(A, -10), why: 'Cut on the wave crest' },
        { command: trim(B, -20), why: 'End before the cup is set down' },
      ],
    });
    expect(result.ok).toBe(true);
    const [queued] = proposals.list();
    expect(queued?.items.map((item) => [item.label, item.affects, item.state])).toEqual([
      ['Trim', 'beach.mp4', 'pending'],
      ['Trim', 'pour.mp4', 'pending'],
    ]);
    expect(notified).toHaveLength(1);
  });

  it('refuses invalid items with reasons, and queues nothing', () => {
    const { proposals } = service();
    const check = (items: { command: unknown; why: string }[]): string[] => {
      const result = proposals.propose({ title: 'x', explanation: '', items });
      return result.ok
        ? []
        : result.error.map((problem) => `${String(problem.item)}: ${problem.message}`);
    };
    // Not a command the assistant may send (internal), and nonsense.
    expect(
      check([{ command: { type: 'timeline.restore', sequenceId: SEQ, patch: {} }, why: '' }])[0],
    ).toMatch(/^0: Not a valid edit/);
    expect(check([{ command: { type: 'shell', run: 'rm -rf ~' }, why: '' }])[0]).toMatch(
      /^0: Not a valid edit/,
    );
    // A clip that doesn't exist, and a second item that only fails after the first one.
    expect(check([{ command: trim(uuid(77), -5), why: '' }])[0]).toMatch(/^0: /);
    expect(
      check([
        { command: trim(A, -10), why: '' },
        { command: trim(A, -45), why: '' }, // 40 - 45 < 1 frame
      ])[0],
    ).toMatch(/^1: /);
    // Two sequences in one proposal.
    expect(
      check([
        { command: trim(A, -5), why: '' },
        {
          command: {
            type: 'timeline.trim',
            sequenceId: OTHER_SEQ,
            clipId: B,
            edge: 'end',
            delta: -5,
            ripple: false,
          },
          why: '',
        },
      ]).join(' '),
    ).toMatch(/same sequence/);
    expect(proposals.list()).toEqual([]);
  });

  it('previews and applies only approved items, as one AI edit with the proposal’s title', async () => {
    const { proposals, applied } = service();
    const result = proposals.propose({
      title: 'Tighten the opening',
      explanation: '',
      items: [
        { command: trim(A, -10), why: '' },
        { command: trim(B, -20), why: '' },
      ],
    });
    const id = result.ok ? result.value.id : '';
    expect((await proposals.apply(id)).ok).toBe(false); // nothing approved yet
    proposals.setItem(id, '1', 'approved');
    proposals.setItem(id, '2', 'rejected');
    const preview = proposals.preview(id);
    expect(preview.ok && preview.value.clips.map((c) => c.duration)).toEqual([40, 50]);
    expect(applied).toEqual([]); // previewing saves nothing
    expect((await proposals.apply(id)).ok).toBe(true);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.label).toBe('AI: Tighten the opening');
    expect(applied[0]?.command).toMatchObject({ type: 'timeline.restore', sequenceId: SEQ });
    expect(proposals.get(id)?.status).toBe('applied');
    expect(proposals.get(id)?.items.map((item) => item.state)).toEqual(['applied', 'rejected']);
    expect((await proposals.apply(id)).ok).toBe(false); // only once
  });

  it('approves everything not rejected, or rejects the whole proposal', () => {
    const { proposals } = service();
    const make = (): string => {
      const result = proposals.propose({
        title: 't',
        explanation: '',
        items: [
          { command: trim(A, -1), why: '' },
          { command: trim(B, -1), why: '' },
        ],
      });
      return result.ok ? result.value.id : '';
    };
    const first = make();
    proposals.setItem(first, '2', 'rejected');
    proposals.approveAll(first);
    expect(proposals.get(first)?.items.map((item) => item.state)).toEqual(['approved', 'rejected']);
    const second = make();
    proposals.reject(second);
    expect(proposals.get(second)?.status).toBe('rejected');
  });

  it('lets the user change a proposed value, re-checking the whole proposal', async () => {
    const { proposals, applied } = service();
    const result = proposals.propose({
      title: 't',
      explanation: '',
      items: [
        { command: trim(A, -10), why: '' },
        { command: trim(A, -10), why: '' },
      ],
    });
    const id = result.ok ? result.value.id : '';
    expect(proposals.editItem(id, '1', trim(A, -5)).ok).toBe(true);
    expect(proposals.get(id)?.items[0]?.command).toMatchObject({ delta: -5 });
    // Malformed, another sequence, or making a later change impossible: refused, nothing changes.
    expect(proposals.editItem(id, '1', { type: 'timeline.trim' }).ok).toBe(false);
    expect(
      proposals.editItem(id, '1', {
        type: 'timeline.trim',
        sequenceId: OTHER_SEQ,
        clipId: A,
        edge: 'end',
        delta: -5,
        ripple: false,
      }).ok,
    ).toBe(false);
    const tooMuch = proposals.editItem(id, '1', trim(A, -39)); // 50 → 11 frames, then 1: still fits
    expect(tooMuch.ok).toBe(true);
    const impossible = proposals.editItem(id, '1', trim(A, -41)); // leaves 9: the second -10 can't
    expect(impossible.ok ? '' : impossible.error.message).toMatch(/Change 2 wouldn’t fit/);
    expect(proposals.get(id)?.items[0]?.command).toMatchObject({ delta: -39 });
    proposals.approveAll(id);
    expect((await proposals.apply(id)).ok).toBe(true);
    expect(applied).toHaveLength(1);
  });

  it('offers alternatives: applying one closes the others, and decisions are remembered', async () => {
    const { proposals, decisions } = service();
    const option = (title: string, delta: number): string => {
      const result = proposals.propose({
        title,
        explanation: '',
        group: 'Ending',
        items: [{ command: trim(B, delta), why: '' }],
      });
      return result.ok ? result.value.id : '';
    };
    const short = option('Short ending', -20);
    const shorter = option('Shorter ending', -30);
    const unrelated = proposals.propose({
      title: 'Other',
      explanation: '',
      items: [{ command: trim(A, -1), why: '' }],
    });
    proposals.approveAll(short);
    expect((await proposals.apply(short)).ok).toBe(true);
    expect(proposals.get(shorter)?.status).toBe('superseded');
    expect(proposals.get(unrelated.ok ? unrelated.value.id : '')?.status).toBe('pending');
    proposals.reject(unrelated.ok ? unrelated.value.id : '');
    // Applied and rejected are remembered; a superseded option isn't a rejection.
    expect(decisions).toEqual([
      { title: 'Short ending', labels: ['Trim'], outcome: 'applied', approved: 1, rejected: 0 },
      { title: 'Other', labels: ['Trim'], outcome: 'rejected', approved: 0, rejected: 0 },
    ]);
  });

  it('proposes recipe changes (e.g. a shot list): checked by the edit engine, applied one by one', async () => {
    const { proposals, applied } = service();
    const recipe = {
      version: 1,
      name: 'Beach reel, slower start',
      width: 1080,
      height: 1920,
      shape: 'footage',
      sourceBpm: 120,
      match: 'close',
      slots: [
        {
          beats: 4,
          seconds: 2,
          transition: 'cut',
          note: 'wide of the bay, steady',
          camera: 'steady',
          colour: null,
        },
        {
          beats: 2,
          seconds: 1,
          transition: 'cut',
          note: 'hand over the lens',
          camera: 'fast',
          colour: null,
        },
      ],
    };
    const result = proposals.propose({
      title: 'Slower start',
      explanation: 'Doubles the first shot.',
      items: [
        {
          command: { type: 'recipe.update', recipeId: RECIPE, recipe },
          why: 'Let the opening breathe',
        },
      ],
    });
    expect(result.ok).toBe(true);
    const id = result.ok ? result.value.id : '';
    expect(proposals.get(id)).toMatchObject({ kind: 'project', sequenceId: null });
    expect(proposals.get(id)?.items[0]?.affects).toBe(
      'recipe “Beach reel” → “Beach reel, slower start”',
    );
    expect(proposals.preview(id).ok).toBe(false); // nothing on the timeline to preview
    proposals.approveAll(id);
    expect((await proposals.apply(id)).ok).toBe(true);
    expect(applied).toEqual([
      { command: { type: 'recipe.update', recipeId: RECIPE, recipe }, label: 'AI: Slower start' },
    ]);

    // A recipe that doesn't exist, and mixing recipes with timeline edits, are refused.
    const missing = proposals.propose({
      title: 'x',
      explanation: '',
      items: [{ command: { type: 'recipe.update', recipeId: uuid(99), recipe }, why: '' }],
    });
    expect(missing.ok ? '' : missing.error[0]?.message).toMatch(/no longer exists/);
    const mixed = proposals.propose({
      title: 'x',
      explanation: '',
      items: [
        { command: { type: 'recipe.update', recipeId: RECIPE, recipe }, why: '' },
        { command: trim(A, -1), why: '' },
      ],
    });
    expect(mixed.ok ? '' : mixed.error[0]?.message).toMatch(/separate proposals/);
  });

  it('proposes transcript fixes: never words corrected by hand, applied from the end backwards', async () => {
    const { proposals, fixes } = service();
    const fix = (start: number, count: number, text: string): unknown => ({
      type: 'transcript.fix',
      mediaId: VID,
      start,
      count,
      before: 'old words',
      text,
    });
    const result = proposals.propose({
      title: 'Fix names',
      explanation: '',
      items: [
        { command: fix(0, 2, 'Hello Lisbon'), why: 'The city’s name' },
        { command: fix(7, 2, 'sa palengke'), why: 'Tagalog, misheard as English' },
      ],
    });
    expect(result.ok).toBe(true);
    const id = result.ok ? result.value.id : '';
    expect(proposals.get(id)).toMatchObject({ kind: 'transcript', sequenceId: null });
    expect(proposals.get(id)?.items[0]).toMatchObject({
      label: 'Transcript fix',
      affects: '“old words” → “Hello Lisbon”',
    });
    expect(proposals.preview(id).ok).toBe(false);
    proposals.approveAll(id);
    expect((await proposals.apply(id)).ok).toBe(true);
    expect(fixes.map((applied) => applied.start)).toEqual([7, 0]); // later words first
    // Hand-corrected words, overlapping fixes and mixing kinds are refused.
    const refuse = (items: { command: unknown; why: string }[]): string => {
      const outcome = proposals.propose({ title: 'x', explanation: '', items });
      return outcome.ok ? '' : outcome.error.map((problem) => problem.message).join(' | ');
    };
    expect(refuse([{ command: fix(4, 3, 'x'), why: '' }])).toMatch(/by hand/);
    expect(
      refuse([
        { command: fix(0, 3, 'a'), why: '' },
        { command: fix(2, 2, 'b'), why: '' },
      ]),
    ).toMatch(/same words/);
    expect(
      refuse([
        { command: fix(0, 1, 'a'), why: '' },
        { command: trim(A, -1), why: '' },
      ]),
    ).toMatch(/separate proposals/);
  });

  it('proposes sequences and their settings as project changes, applied one by one', async () => {
    const { proposals, applied } = service();
    const result = proposals.propose({
      title: 'Vertical reel',
      explanation: 'A 9:16 sequence at the footage’s rate',
      items: [
        {
          command: {
            type: 'sequence.create',
            sequenceId: uuid(30),
            name: 'Lisbon reel',
            frameRate: { num: 30000, den: 1001 },
            width: 1080,
            height: 1920,
            trackIds: [uuid(31), uuid(32), uuid(33), uuid(34)],
          },
          why: 'Instagram is vertical',
        },
        {
          command: { type: 'sequence.update', sequenceId: SEQ, width: 1080, height: 1920 },
          why: 'Make the existing one vertical too',
        },
      ],
    });
    expect(result.ok).toBe(true);
    const id = result.ok ? result.value.id : '';
    expect(proposals.get(id)?.kind).toBe('project');
    expect(proposals.get(id)?.items.map((item) => item.affects)).toEqual([
      'new sequence “Lisbon reel” (1080×1920, 29.97 fps)',
      'sequence “Reel”: 1080×1920',
    ]);
    proposals.approveAll(id);
    expect((await proposals.apply(id)).ok).toBe(true);
    expect(JSON.stringify(applied.map((entry) => entry.command))).toMatch(
      /sequence\.create.*sequence\.update/,
    );
  });
});
