/**
 * The approval queue for assistant proposals. A proposal is checked before it's queued (each
 * command against the allowed schemas, then dry-run in order on the current timeline); nothing
 * changes until the user approves. Applying turns the approved items into one undoable edit,
 * recorded as an AI operation.
 */
import type { AiDecision } from '../app-store';
import { randomUUID } from 'node:crypto';

import { ProposableCommandSchema } from '../../shared/ai/proposal';
import type {
  Proposal,
  ProposalInput,
  ProposalItem,
  ProposableCommand,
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
  /** Applies one timeline restore as an AI edit with a history label. */
  readonly applyAi: (command: unknown, label: string) => Promise<Result<unknown>>;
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

function decision(proposal: Proposal, outcome: 'applied' | 'rejected'): AiDecision {
  return {
    title: proposal.title,
    labels: [...new Set(proposal.items.map((item) => item.label))],
    outcome,
    approved: proposal.items.filter((item) => item.state === 'approved').length,
    rejected: proposal.items.filter((item) => item.state === 'rejected').length,
  };
}

function sequenceOf(command: ProposableCommand): string {
  return command.sequenceId;
}

/** Clip ids a command names (to say which clips it touches). */
function clipIdsOf(command: ProposableCommand): string[] {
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
        problems.push({
          item: index,
          message: `Not a valid edit${issue === undefined ? '' : ` (${issue.path.join('.')}: ${issue.message})`}`,
        });
      }
    });
    if (problems.length > 0) {
      return err(problems);
    }
    const sequenceId = commands[0] === undefined ? '' : sequenceOf(commands[0]);
    commands.forEach((command, index) => {
      if (sequenceOf(command) !== sequenceId) {
        problems.push({
          item: index,
          message: 'All items of a proposal must edit the same sequence',
        });
      }
    });
    const before = this.deps.sequence(sequenceId);
    if (before === null) {
      return err([{ item: 0, message: 'That sequence doesn’t exist' }]);
    }
    // Dry run, in order, as they'd be applied.
    let state = before;
    commands.forEach((command, index) => {
      if (problems.length > 0) {
        return;
      }
      const after = applyTimelineCommand(state, command, this.deps.media());
      if (after.ok) {
        state = after.value;
      } else {
        problems.push({ item: index, message: after.error.message });
      }
    });
    if (problems.length > 0) {
      return err(problems);
    }
    const proposal: Proposal = {
      id: randomUUID(),
      title: input.title,
      explanation: input.explanation,
      group: input.group ?? null,
      sequenceId,
      createdAt: new Date().toISOString(),
      status: 'pending',
      items: commands.map((command, index) => ({
        id: String(index + 1),
        why: input.items[index]?.why ?? '',
        label: describeCommand(command),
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
      const issue = parsed.error.issues[0];
      return err(
        appError(
          'VALIDATION',
          `Not a valid edit${issue === undefined ? '' : ` (${issue.path.join('.')}: ${issue.message})`}`,
        ),
      );
    }
    if (sequenceOf(parsed.data) !== proposal.sequenceId) {
      return err(appError('VALIDATION', 'A change can’t move to another sequence'));
    }
    const items = proposal.items.map((item) =>
      item.id === itemId
        ? { ...item, command: parsed.data, affects: this.affects(proposal.sequenceId, parsed.data) }
        : item,
    );
    let state = this.deps.sequence(proposal.sequenceId);
    if (state === null) {
      return err(appError('NOT_FOUND', 'That sequence no longer exists'));
    }
    for (const item of items) {
      const after = applyTimelineCommand(state, item.command, this.deps.media());
      if (!after.ok) {
        return err(
          appError('VALIDATION', `Change ${item.id} wouldn’t fit: ${after.error.message}`),
        );
      }
      state = after.value;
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
    const before = this.deps.sequence(proposal.sequenceId);
    const after = this.outcome(proposal);
    if (before === null || !after.ok) {
      return after.ok ? err(appError('NOT_FOUND', 'That sequence no longer exists')) : after;
    }
    const patch = diffTimeline(before, after.value);
    if (!isEmptyPatch(patch)) {
      const applied = await this.deps.applyAi(
        { type: 'timeline.restore', sequenceId: proposal.sequenceId, patch },
        `AI: ${proposal.title}`,
      );
      if (!applied.ok) {
        return applied;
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
    const before = this.deps.sequence(proposal.sequenceId);
    if (before === null) {
      return err(appError('NOT_FOUND', 'That sequence no longer exists'));
    }
    let state = before;
    for (const item of proposal.items) {
      if (item.state !== 'approved') {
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

  private affects(sequenceId: string, command: ProposableCommand): string {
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
