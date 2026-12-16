/**
 * The approval queue for assistant proposals. A proposal is checked before it's queued: each
 * command against the allowed schemas, then timeline edits are dry-run in order on the current
 * timeline and recipe changes are validated by the edit engine. Nothing changes until the user
 * approves. Timeline edits apply as one undoable edit; recipe changes one by one. All are
 * recorded as AI operations.
 */
import type { AiDecision } from '../app-store';
import { randomUUID } from 'node:crypto';

import {
  isProjectCommand,
  isTranscriptFix,
  ProposableCommandSchema,
} from '../../shared/ai/proposal';
import type {
  Proposal,
  ProposalInput,
  ProposalItem,
  ProposableCommand,
  TimelineProposable,
  TranscriptFix,
} from '../../shared/ai/proposal';
import { describeCommand } from '../../shared/commands/edit-command';
import { appError } from '../../shared/errors';
import type { SequenceTimeline } from '../../shared/model/timeline';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { applyTimelineCommand } from '../../shared/timeline/edit';
import type { MediaLookup } from '../../shared/timeline/media-facts';
import { diffTimeline, isEmptyPatch } from '../../shared/timeline/patch';

export interface ProposalDeps {
  /** The sequence as it is now (null when it doesn't exist). */
  readonly sequence: (sequenceId: string) => SequenceTimeline | null;
  readonly media: () => MediaLookup;
  /** Names for clips, for "which clips it touches". */
  readonly clipName: (sequenceId: string, clipId: string) => string | null;
  /** Checks and saves a Claude fix to a transcript (never words the user corrected). */
  readonly checkFix: (fix: TranscriptFix) => Result<null>;
  readonly applyFix: (fix: TranscriptFix) => Result<null>;
  /** Applies one command as an AI edit with a history label. */
  readonly applyAi: (command: unknown, label: string) => Promise<Result<unknown>>;
  /** Checks a project command (e.g. a recipe change) against the project as it is now. */
  readonly validate: (command: unknown) => Result<void>;
  /** A recipe's name, for saying what a change touches. */
  readonly recipeName: (recipeId: string) => string | null;
  readonly onChanged: (proposals: readonly Proposal[]) => void;
  /** What the user decided (style memory). */
  readonly onDecision: (decision: AiDecision) => void;
}

/** One problem per failing item, for whoever proposed it to fix. */
export interface ProposalProblem {
  readonly item: number;
  readonly message: string;
}

const KEEP = 30;

function notValid(issue: { path: PropertyKey[]; message: string } | undefined): string {
  return `Not a valid edit${issue === undefined ? '' : ` (${issue.path.map(String).join('.')}: ${issue.message})`}`;
}

function fps(rate: { readonly num: number; readonly den: number }): string {
  return `${String(Number((rate.num / rate.den).toFixed(3)))} fps`;
}

function kindOf(command: ProposableCommand): Proposal['kind'] {
  return isTranscriptFix(command)
    ? 'transcript'
    : isProjectCommand(command)
      ? 'project'
      : 'timeline';
}

function isTimelineProposable(command: ProposableCommand): command is TimelineProposable {
  return kindOf(command) === 'timeline';
}

function labelOf(command: ProposableCommand): string {
  return isTranscriptFix(command) ? 'Transcript fix' : describeCommand(command);
}

function decision(proposal: Proposal, outcome: 'applied' | 'rejected'): AiDecision {
  return {
    title: proposal.title,
    labels: [...new Set(proposal.items.map((item) => item.label))],
    outcome,
    approved: proposal.items.filter((item) => item.state === 'approved').length,
    rejected: proposal.items.filter((item) => item.state === 'rejected').length,
  };
}

/** Clip ids a command names (to say which clips it touches). */
function clipIdsOf(command: TimelineProposable): string[] {
  const ids: string[] = [];
  if ('clipId' in command) {
    ids.push(command.clipId);
  }
  if ('clipIds' in command) {
    ids.push(...command.clipIds);
  }
  return ids;
}

export class ProposalService {
  private proposals: Proposal[] = [];

  constructor(private readonly deps: ProposalDeps) {}

  list(): readonly Proposal[] {
    return this.proposals;
  }

  get(id: string): Proposal | undefined {
    return this.proposals.find((proposal) => proposal.id === id);
  }

  /** Checks a proposal and queues it, or says what's wrong with each failing item. */
  propose(input: ProposalInput): Result<Proposal, ProposalProblem[]> {
    const problems: ProposalProblem[] = [];
    const commands: ProposableCommand[] = [];
    input.items.forEach((item, index) => {
      const parsed = ProposableCommandSchema.safeParse(item.command);
      if (parsed.success) {
        commands.push(parsed.data);
      } else {
        const issue = parsed.error.issues[0];
        problems.push({ item: index, message: notValid(issue) });
      }
    });
    if (problems.length > 0) {
      return err(problems);
    }
    if (new Set(commands.map(kindOf)).size > 1) {
      return err([
        {
          item: 0,
          message:
            'Keep timeline edits, project changes (recipes, sequences) and transcript fixes in separate proposals',
        },
      ]);
    }
    const kind = commands[0] === undefined ? 'timeline' : kindOf(commands[0]);
    const sequenceId = kind === 'timeline' ? this.timelineProblems(commands, problems) : null;
    if (kind === 'project') {
      commands.forEach((command, index) => {
        const valid = this.deps.validate(command);
        if (!valid.ok) {
          problems.push({ item: index, message: valid.error.message });
        }
      });
    }
    if (kind === 'transcript') {
      this.fixProblems(commands, problems);
    }
    if (problems.length > 0) {
      return err(problems);
    }
    const proposal: Proposal = {
      id: randomUUID(),
      title: input.title,
      explanation: input.explanation,
      group: input.group ?? null,
      kind,
      sequenceId,
      createdAt: new Date().toISOString(),
      status: 'pending',
      items: commands.map((command, index) => ({
        id: String(index + 1),
        why: input.items[index]?.why ?? '',
        label: labelOf(command),
        affects: this.affects(sequenceId, command),
        command,
        state: 'pending',
      })),
    };
    this.proposals = [proposal, ...this.proposals].slice(0, KEEP);
    this.changed();
    return ok(proposal);
  }

  setItem(
    proposalId: string,
    itemId: string,
    state: 'pending' | 'approved' | 'rejected',
  ): Result<null> {
    return this.update(proposalId, (proposal) => ({
      ...proposal,
      items: proposal.items.map((item) => (item.id === itemId ? { ...item, state } : item)),
    }));
  }

  /** Replaces one change's command (the user edited a value); the whole proposal is re-checked. */
  editItem(proposalId: string, itemId: string, command: unknown): Result<null> {
    const proposal = this.get(proposalId);
    if (proposal?.status !== 'pending') {
      return err(appError('NOT_FOUND', 'That proposal is no longer waiting'));
    }
    const parsed = ProposableCommandSchema.safeParse(command);
    if (!parsed.success) {
      return err(appError('VALIDATION', notValid(parsed.error.issues[0])));
    }
    const edited = parsed.data;
    if (kindOf(edited) !== proposal.kind) {
      return err(appError('VALIDATION', 'A change can’t switch to another kind of change'));
    }
    const items = proposal.items.map((item) =>
      item.id === itemId
        ? { ...item, command: edited, affects: this.affects(proposal.sequenceId, edited) }
        : item,
    );
    if (proposal.kind === 'project') {
      const valid = this.deps.validate(edited);
      if (!valid.ok) {
        return valid;
      }
    } else if (proposal.kind === 'transcript') {
      const problems: ProposalProblem[] = [];
      this.fixProblems(
        items.map((item) => item.command),
        problems,
      );
      const first = problems[0];
      if (first !== undefined) {
        return err(appError('VALIDATION', `Change ${String(first.item + 1)}: ${first.message}`));
      }
    } else {
      const problems: ProposalProblem[] = [];
      const sequenceId = this.timelineProblems(
        items.map((item) => item.command),
        problems,
      );
      if (sequenceId !== proposal.sequenceId) {
        return err(appError('VALIDATION', 'A change can’t move to another sequence'));
      }
      const first = problems[0];
      if (first !== undefined) {
        return err(
          appError('VALIDATION', `Change ${String(first.item + 1)} wouldn’t fit: ${first.message}`),
        );
      }
    }
    return this.update(proposalId, (current) => ({ ...current, items }));
  }

  approveAll(proposalId: string): Result<null> {
    return this.update(proposalId, (proposal) => ({
      ...proposal,
      items: proposal.items.map((item): ProposalItem => ({
        ...item,
        state: item.state === 'rejected' ? 'rejected' : 'approved',
      })),
    }));
  }

  reject(proposalId: string): Result<null> {
    const proposal = this.get(proposalId);
    if (proposal?.status === 'pending') {
      this.deps.onDecision(decision(proposal, 'rejected'));
    }
    return this.update(proposalId, (current) => ({
      ...current,
      status: 'rejected',
      items: current.items.map((item): ProposalItem => ({ ...item, state: 'rejected' })),
    }));
  }

  /** The sequence with the approved items applied — for previewing, nothing is saved. */
  preview(proposalId: string): Result<SequenceTimeline> {
    const proposal = this.get(proposalId);
    if (proposal === undefined) {
      return err(appError('NOT_FOUND', 'That proposal is gone'));
    }
    if (proposal.kind !== 'timeline') {
      return err(
        appError(
          'VALIDATION',
          'Only timeline edits change the timeline, so there’s nothing to preview',
        ),
      );
    }
    return this.outcome(proposal);
  }

  /** Applies the approved items as one undoable AI edit. */
  async apply(proposalId: string): Promise<Result<null>> {
    const proposal = this.get(proposalId);
    if (proposal?.status !== 'pending') {
      return err(appError('NOT_FOUND', 'That proposal is no longer waiting'));
    }
    if (!proposal.items.some((item) => item.state === 'approved')) {
      return err(appError('VALIDATION', 'Approve at least one change first'));
    }
    if (proposal.kind === 'transcript') {
      // Last words first, so earlier positions still hold if a fix changes the word count.
      const fixes = proposal.items
        .filter((item) => item.state === 'approved')
        .flatMap((item) =>
          isTranscriptFix(item.command) ? [{ id: item.id, fix: item.command }] : [],
        )
        .sort((a, b) =>
          a.fix.mediaId === b.fix.mediaId
            ? b.fix.start - a.fix.start
            : a.fix.mediaId.localeCompare(b.fix.mediaId),
        );
      for (const { id, fix } of fixes) {
        const applied = this.deps.applyFix(fix);
        if (!applied.ok) {
          return err(appError(applied.error.code, `Change ${id}: ${applied.error.message}`));
        }
      }
    } else if (proposal.kind === 'project') {
      for (const item of proposal.items) {
        if (item.state !== 'approved') {
          continue;
        }
        const applied = await this.deps.applyAi(item.command, `AI: ${proposal.title}`);
        if (!applied.ok) {
          return err(appError(applied.error.code, `Change ${item.id}: ${applied.error.message}`));
        }
      }
    } else {
      const before = proposal.sequenceId === null ? null : this.deps.sequence(proposal.sequenceId);
      const after = this.outcome(proposal);
      if (before === null || !after.ok) {
        return after.ok ? err(appError('NOT_FOUND', 'That sequence no longer exists')) : after;
      }
      const patch = diffTimeline(before, after.value);
      if (!isEmptyPatch(patch)) {
        const applied = await this.deps.applyAi(
          { type: 'timeline.restore', sequenceId: before.sequence.id, patch },
          `AI: ${proposal.title}`,
        );
        if (!applied.ok) {
          return applied;
        }
      }
    }
    this.deps.onDecision(decision(proposal, 'applied'));
    // The other options in its group are no longer needed.
    if (proposal.group !== null) {
      this.proposals = this.proposals.map((other) =>
        other.id !== proposalId && other.group === proposal.group && other.status === 'pending'
          ? { ...other, status: 'superseded' }
          : other,
      );
    }
    return this.update(proposalId, (current) => ({
      ...current,
      status: 'applied',
      items: current.items.map((item): ProposalItem => ({
        ...item,
        state: item.state === 'approved' ? 'applied' : 'rejected',
      })),
    }));
  }

  /** Clears proposals (e.g. when another project opens). */
  clear(): void {
    this.proposals = [];
    this.changed();
  }

  /** The approved items applied in order to the sequence as it is now (re-checked). */
  private outcome(proposal: Proposal): Result<SequenceTimeline> {
    const before = proposal.sequenceId === null ? null : this.deps.sequence(proposal.sequenceId);
    if (before === null) {
      return err(appError('NOT_FOUND', 'That sequence no longer exists'));
    }
    let state = before;
    for (const item of proposal.items) {
      if (item.state !== 'approved' || !isTimelineProposable(item.command)) {
        continue;
      }
      const after = applyTimelineCommand(state, item.command, this.deps.media());
      if (!after.ok) {
        return err(
          appError(
            'VALIDATION',
            `Change ${item.id} no longer fits the timeline: ${after.error.message}`,
          ),
        );
      }
      state = after.value;
    }
    return ok(state);
  }

  /**
   * Timeline edits: all to one sequence, dry-run in order on it as it is now. Records problems;
   * returns the sequence id (null if there isn't one).
   */
  private timelineProblems(
    commands: readonly ProposableCommand[],
    problems: ProposalProblem[],
  ): string | null {
    const timeline = commands.filter(isTimelineProposable);
    const sequenceId = timeline[0]?.sequenceId ?? null;
    timeline.forEach((command, index) => {
      if (command.sequenceId !== sequenceId) {
        problems.push({
          item: index,
          message: 'All items of a proposal must edit the same sequence',
        });
      }
    });
    const before = sequenceId === null ? null : this.deps.sequence(sequenceId);
    if (before === null) {
      problems.push({ item: 0, message: 'That sequence doesn’t exist' });
      return sequenceId;
    }
    let state = before;
    for (const [index, command] of timeline.entries()) {
      if (problems.length > 0) {
        break;
      }
      const after = applyTimelineCommand(state, command, this.deps.media());
      if (after.ok) {
        state = after.value;
      } else {
        problems.push({ item: index, message: after.error.message });
      }
    }
    return sequenceId;
  }

  /** Transcript fixes: each must still fit (see fixProblem), and two on one clip mustn't overlap. */
  private fixProblems(commands: readonly ProposableCommand[], problems: ProposalProblem[]): void {
    const fixes = commands.flatMap((command, index) =>
      isTranscriptFix(command) ? [{ index, fix: command }] : [],
    );
    for (const { index, fix } of fixes) {
      const valid = this.deps.checkFix(fix);
      if (!valid.ok) {
        problems.push({ item: index, message: valid.error.message });
      }
      const overlaps = fixes.some(
        (other) =>
          other.index < index &&
          other.fix.mediaId === fix.mediaId &&
          other.fix.start < fix.start + fix.count &&
          fix.start < other.fix.start + other.fix.count,
      );
      if (overlaps) {
        problems.push({ item: index, message: 'Two fixes change the same words' });
      }
    }
  }

  private affects(sequenceId: string | null, command: ProposableCommand): string {
    if (isTranscriptFix(command)) {
      const clip = (text: string): string => (text.length > 70 ? `${text.slice(0, 67)}…` : text);
      return `“${clip(command.before)}” → “${clip(command.text)}”`;
    }
    if (command.type === 'sequence.generate') {
      return `new sequence “${command.sequence.name}” (${String(command.clips.length)} clips, ${String(command.markers.length)} slots)`;
    }
    if (command.type === 'sequence.create') {
      return `new sequence “${command.name}” (${String(command.width)}×${String(command.height)}, ${fps(command.frameRate)})`;
    }
    if (command.type === 'sequence.update') {
      const current = this.deps.sequence(command.sequenceId)?.sequence;
      const changes = [
        command.name === undefined ? null : `name “${command.name}”`,
        command.width === undefined || command.height === undefined
          ? null
          : `${String(command.width)}×${String(command.height)}`,
        command.frameRate === undefined ? null : fps(command.frameRate),
      ].filter((part) => part !== null);
      return `sequence “${current?.name ?? 'unknown'}”: ${changes.join(', ')}`;
    }
    if (isProjectCommand(command)) {
      const before =
        command.type === 'recipe.update' ? this.deps.recipeName(command.recipeId) : null;
      return before === null || before === command.recipe.name
        ? `recipe “${command.recipe.name}”`
        : `recipe “${before}” → “${command.recipe.name}”`;
    }
    if (sequenceId === null) {
      return '';
    }
    const names = [
      ...new Set(clipIdsOf(command).map((id) => this.deps.clipName(sequenceId, id) ?? 'a clip')),
    ];
    return names.length === 0
      ? ''
      : names.slice(0, 4).join(', ') +
          (names.length > 4 ? ` and ${String(names.length - 4)} more` : '');
  }

  private update(proposalId: string, change: (proposal: Proposal) => Proposal): Result<null> {
    const proposal = this.get(proposalId);
    if (proposal === undefined) {
      return err(appError('NOT_FOUND', 'That proposal is gone'));
    }
    this.proposals = this.proposals.map((candidate) =>
      candidate.id === proposalId ? change(candidate) : candidate,
    );
    this.changed();
    return ok(null);
  }

  private changed(): void {
    this.deps.onChanged(this.proposals);
  }
}
