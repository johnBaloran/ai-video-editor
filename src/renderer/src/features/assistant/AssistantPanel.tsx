import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import type { PendingJob } from '../../../../shared/ai/job-request';
import type { Proposal, ProposalItem } from '../../../../shared/ai/proposal';
import { call, inform, setAssistantPreview, setSettingsOpen, useAppState } from '../../state/store';
import { ChangeEditor } from './ChangeEditor';
import { JobRequestCard } from './JobRequestCard';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

const JOB_STATUS: Readonly<Record<PendingJob['status'], string>> = {
  waiting: 'Waiting',
  allowed: 'Allowed',
  denied: 'Denied',
  expired: 'Not answered',
  failed: 'Failed',
};

const STATE_TEXT: Readonly<Record<ProposalItem['state'], string>> = {
  pending: 'Waiting',
  approved: 'Approved',
  rejected: 'Rejected',
  applied: 'Applied',
};

/**
 * The assistant's proposals: what each change does, which clips it touches and why — approve or
 * reject each, preview, then apply as one undoable edit. Nothing changes without approval.
 */
export function AssistantPanel(): ReactElement {
  const [proposals, setProposals] = useState<readonly Proposal[]>([]);
  const [jobs, setJobs] = useState<readonly PendingJob[]>([]);
  const [bridge, setBridge] = useState<{ enabled: boolean; listening: boolean } | null>(null);
  const preview = useAppState((state) => state.assistantPreview);
  const settingsOpen = useAppState((state) => state.settingsOpen);

  useEffect(() => {
    void call('assistant:list', {}).then((result) => {
      if (result.ok) {
        setProposals(result.value);
      }
    });
    return window.api.on('assistant:changed', setProposals);
  }, []);
  useEffect(() => {
    void call('assistant:jobs', {}).then((result) => {
      if (result.ok) {
        setJobs(result.value);
      }
    });
    return window.api.on('assistant:jobsChanged', setJobs);
  }, []);
  useEffect(() => {
    if (settingsOpen) {
      return undefined;
    }
    let live = true;
    void call('assistant:bridgeStatus', {}).then((result) => {
      if (live && result.ok) {
        setBridge(result.value);
      }
    });
    const stopWatching = window.api.on('assistant:bridgeChanged', setBridge);
    return () => {
      live = false;
      stopWatching();
    };
  }, [settingsOpen]);

  const pending = proposals.filter((proposal) => proposal.status === 'pending');
  const asking = jobs.filter((job) => job.status === 'waiting');
  const asked = jobs.filter((job) => job.status !== 'waiting');
  const past = proposals.filter((proposal) => proposal.status !== 'pending');

  return (
    <div className="flex h-full flex-col overflow-y-auto p-2 text-xs" data-testid="assistant-panel">
      {preview !== null ? (
        <div
          role="status"
          className="mb-2 flex items-center gap-2 rounded border border-sky-700 bg-sky-950/60 p-1.5 text-sky-100"
        >
          <span className="flex-1">Previewing a proposal — not saved.</span>
          <button
            type="button"
            className={button}
            onClick={() => {
              setAssistantPreview(null);
            }}
          >
            Stop preview
          </button>
        </div>
      ) : null}
      {asking.map((job) => (
        <JobRequestCard key={job.id} job={job} />
      ))}
      {pending.length === 0 && asking.length === 0 ? (
        <div className="text-neutral-500">
          {bridge?.listening === true ? (
            <p>
              Connected. Ask Claude Code for edits — its proposals appear here for you to approve.
            </p>
          ) : bridge?.enabled === true ? (
            <div role="status" className="text-amber-300">
              <p>Connection closed — Claude Code can’t reach the app right now.</p>
              <button
                type="button"
                className={`${button} mt-1.5`}
                onClick={() => {
                  void call('assistant:setBridge', { enabled: true }).then((result) => {
                    if (result.ok) {
                      setBridge(result.value);
                    }
                  });
                }}
              >
                Reopen
              </button>
            </div>
          ) : (
            <>
              <p>
                Let Claude Code suggest edits: they appear here, and nothing changes until you
                approve.
              </p>
              <button
                type="button"
                className={`${button} mt-1.5`}
                onClick={() => {
                  setSettingsOpen(true);
                }}
              >
                Connect Claude Code…
              </button>
            </>
          )}
        </div>
      ) : (
        pending.map((proposal) => (
          <ProposalCard
            key={proposal.id}
            proposal={proposal}
            previewing={preview?.proposalId === proposal.id}
          />
        ))
      )}
      {asked.length > 0 ? (
        <section aria-label="Requests" className="mt-3 text-neutral-500">
          <h3 className="mb-1 text-[10px] font-semibold tracking-wide uppercase">Requests</h3>
          <ul className="space-y-0.5">
            {asked.map((job) => (
              <li key={job.id}>
                {JOB_STATUS[job.status]} · {job.summary}
                {job.status === 'failed' && job.outcome !== null ? (
                  <span className="text-amber-500"> — {job.outcome}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {past.length > 0 ? (
        <section aria-label="AI history" className="mt-3 text-neutral-500">
          <h3 className="mb-1 text-[10px] font-semibold tracking-wide uppercase">History</h3>
          <ul className="space-y-0.5">
            {past.map((proposal) => (
              <li key={proposal.id}>
                {proposal.status === 'applied'
                  ? 'Applied'
                  : proposal.status === 'superseded'
                    ? 'Not chosen'
                    : 'Rejected'}{' '}
                · {proposal.title}
                {proposal.status === 'applied' ? (
                  <span className="text-neutral-600"> (undo with ⌘Z)</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ProposalCard({
  proposal,
  previewing,
}: {
  readonly proposal: Proposal;
  readonly previewing: boolean;
}): ReactElement {
  const approved = proposal.items.filter((item) => item.state === 'approved').length;
  const [editing, setEditing] = useState<string | null>(null);
  const setItem = (item: ProposalItem, state: 'pending' | 'approved' | 'rejected'): void => {
    void call('assistant:setItem', { proposalId: proposal.id, itemId: item.id, state });
  };
  return (
    <article
      aria-label={`Proposal: ${proposal.title}`}
      className="mb-2 rounded border border-neutral-700 bg-neutral-900 p-2"
    >
      {proposal.group === null && proposal.kind === 'timeline' ? null : (
        <p className="text-[10px] tracking-wide text-sky-400 uppercase">
          {[
            proposal.kind === 'transcript'
              ? 'Transcript fixes'
              : proposal.kind === 'project'
                ? proposal.items.some(
                    (item) =>
                      item.command.type === 'sequence.generate' ||
                      item.command.type === 'sequence.create',
                  )
                  ? 'New sequence'
                  : proposal.items.some((item) => item.command.type === 'sequence.update')
                    ? 'Sequence settings'
                    : 'Recipe change'
                : null,
            proposal.group === null ? null : `Option · ${proposal.group}`,
          ]
            .filter((part) => part !== null)
            .join(' · ')}
        </p>
      )}
      <h3 className="text-sm font-semibold text-neutral-100">{proposal.title}</h3>
      {proposal.explanation === '' ? null : (
        <p className="mt-0.5 whitespace-pre-wrap text-neutral-400">{proposal.explanation}</p>
      )}
      <ol className="mt-1.5 space-y-1" aria-label="Changes">
        {proposal.items.map((item) => (
          <li key={item.id} className="flex items-start gap-1.5 rounded bg-neutral-950/60 p-1">
            <span className="w-4 shrink-0 text-right text-neutral-500">{item.id}.</span>
            <span className="min-w-0 flex-1">
              <span className="text-neutral-200">{item.label}</span>
              {item.affects === '' ? null : (
                <span className="text-neutral-400"> · {item.affects}</span>
              )}
              {item.why === '' ? null : <span className="block text-neutral-500">{item.why}</span>}
              {editing === item.id ? (
                <ChangeEditor
                  proposalId={proposal.id}
                  item={item}
                  onDone={() => {
                    setEditing(null);
                  }}
                />
              ) : null}
            </span>
            <span className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                aria-label={`Edit change ${item.id}`}
                title="Change a value before approving"
                className="rounded px-1.5 py-0.5 text-neutral-400 hover:bg-neutral-800"
                onClick={() => {
                  setEditing(editing === item.id ? null : item.id);
                }}
              >
                ✎
              </button>
              <button
                type="button"
                aria-label={`Approve change ${item.id}`}
                aria-pressed={item.state === 'approved'}
                className={`rounded px-1.5 py-0.5 ${item.state === 'approved' ? 'bg-emerald-700 text-white' : 'text-neutral-400 hover:bg-neutral-800'}`}
                onClick={() => {
                  setItem(item, item.state === 'approved' ? 'pending' : 'approved');
                }}
              >
                ✓
              </button>
              <button
                type="button"
                aria-label={`Reject change ${item.id}`}
                aria-pressed={item.state === 'rejected'}
                className={`rounded px-1.5 py-0.5 ${item.state === 'rejected' ? 'bg-rose-800 text-white' : 'text-neutral-400 hover:bg-neutral-800'}`}
                onClick={() => {
                  setItem(item, item.state === 'rejected' ? 'pending' : 'rejected');
                }}
              >
                ✕
              </button>
              <span className="sr-only">{STATE_TEXT[item.state]}</span>
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <button
          type="button"
          className={button}
          onClick={() => void call('assistant:approveAll', { proposalId: proposal.id })}
        >
          Approve all
        </button>
        {proposal.kind !== 'timeline' ? null : (
          <button
            type="button"
            className={button}
            disabled={approved === 0}
            onClick={() => {
              if (previewing) {
                setAssistantPreview(null);
                return;
              }
              void call('assistant:preview', { proposalId: proposal.id }).then((result) => {
                if (result.ok) {
                  setAssistantPreview({ proposalId: proposal.id, sequence: result.value });
                }
              });
            }}
          >
            {previewing ? 'Stop preview' : 'Preview'}
          </button>
        )}
        <button
          type="button"
          className={button}
          disabled={approved === 0}
          onClick={() => {
            setAssistantPreview(null);
            void call('assistant:apply', { proposalId: proposal.id }).then((result) => {
              if (result.ok) {
                inform(`Applied “${proposal.title}” — undo with ⌘Z.`);
              }
            });
          }}
        >
          Apply{' '}
          {approved === 0 ? '' : `${String(approved)} ${approved === 1 ? 'change' : 'changes'}`}
        </button>
        <button
          type="button"
          className={button}
          onClick={() => {
            setAssistantPreview(null);
            void call('assistant:reject', { proposalId: proposal.id });
          }}
        >
          Reject
        </button>
      </div>
    </article>
  );
}
