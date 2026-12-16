import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { APPLY_MODES, JOB_MODES } from '../../../../shared/ai/job-request';
import type { ApplyMode, JobMode } from '../../../../shared/ai/job-request';
import type { BridgeStatus } from '../../../../shared/ai/status';
import { call, inform } from '../../state/store';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

/** Settings › Claude Code: let Claude Code propose edits through a private, local connection. */
export function ClaudeCodeSettings(): ReactElement | null {
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  const [preferences, setPreferences] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [jobMode, setJobMode] = useState<JobMode | null>(null);
  const [applyMode, setApplyMode] = useState<ApplyMode | null>(null);
  useEffect(() => window.api.on('assistant:bridgeChanged', setStatus), []);
  useEffect(() => {
    let live = true;
    void call('assistant:bridgeStatus', {}).then((result) => {
      if (live && result.ok) {
        setStatus(result.value);
      }
    });
    void call('assistant:getApplyMode', {}).then((result) => {
      if (live && result.ok) {
        setApplyMode(result.value);
      }
    });
    void call('assistant:getJobMode', {}).then((result) => {
      if (live && result.ok) {
        setJobMode(result.value);
      }
    });
    void call('assistant:getPreferences', {}).then((result) => {
      if (live && result.ok) {
        setPreferences(result.value);
      }
    });
    return () => {
      live = false;
    };
  }, []);
  if (status === null) {
    return null;
  }
  return (
    <section aria-label="Claude Code" className="mt-4 text-xs text-neutral-300">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Claude Code
      </h3>
      <label className="flex items-center gap-2 py-0.5">
        <input
          type="checkbox"
          checked={status.enabled}
          onChange={(event) => {
            const enabled = event.target.checked;
            setStatus({ ...status, enabled });
            setProblem(null);
            void call('assistant:setBridge', { enabled }).then(async (result) => {
              if (result.ok) {
                setStatus(result.value);
                return;
              }
              setProblem(result.error.message);
              const current = await call('assistant:bridgeStatus', {});
              if (current.ok) {
                setStatus(current.value);
              }
            });
          }}
        />
        Allow Claude Code to connect
      </label>
      <p className="mt-0.5 text-neutral-500" data-testid="bridge-status">
        {status.listening
          ? 'Listening on a private connection only this Mac account can use. Claude Code can read this project and propose edits; nothing changes until you approve them in the Assistant panel.'
          : status.enabled
            ? 'Allowed, but the connection is closed — Claude Code can’t reach the app. Untick and tick the box to reopen it.'
            : 'Off. Claude Code can’t see or change anything.'}
      </p>
      {applyMode === null ? null : (
        <label className="mt-1.5 flex items-center gap-2 text-neutral-400">
          Claude’s edits
          <select
            aria-label="Claude’s edits"
            className="rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-xs text-neutral-200"
            value={applyMode}
            onChange={(event) => {
              const mode = APPLY_MODES.find((candidate) => candidate === event.target.value);
              if (mode !== undefined) {
                setApplyMode(mode);
                void call('assistant:setApplyMode', { mode });
              }
            }}
          >
            <option value="review">Wait for my approval</option>
            <option value="auto">Apply straight away (undo with ⌘Z)</option>
          </select>
        </label>
      )}
      {applyMode === 'auto' ? (
        <p className="mt-0.5 text-neutral-500">
          Valid edits apply as soon as Claude proposes them — a timeline change is one ⌘Z.
          Alternatives still wait for you to choose.
        </p>
      ) : null}
      {jobMode === null ? null : (
        <label className="mt-1.5 flex items-center gap-2 text-neutral-400">
          When Claude asks to transcribe, analyse or describe clips
          <select
            aria-label="When Claude asks to run a job"
            className="rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-xs text-neutral-200"
            value={jobMode}
            onChange={(event) => {
              const mode = JOB_MODES.find((candidate) => candidate === event.target.value);
              if (mode !== undefined) {
                setJobMode(mode);
                void call('assistant:setJobMode', { mode });
              }
            }}
          >
            <option value="ask">Ask me first</option>
            <option value="run">Run straight away</option>
          </select>
        </label>
      )}
      {problem === null ? null : (
        <p role="alert" className="mt-0.5 text-amber-400">
          {problem}
        </p>
      )}
      {status.enabled ? (
        <div className="mt-1.5">
          <p className="text-neutral-400">Register it with Claude Code once, in a terminal:</p>
          <pre
            className="mt-1 max-h-24 overflow-auto rounded bg-neutral-950 p-1.5 font-mono text-[10px] break-all whitespace-pre-wrap text-neutral-300 select-text"
            data-testid="bridge-command"
          >
            {status.command}
          </pre>
          <button
            type="button"
            className={`${button} mt-1`}
            onClick={() => {
              void call('app:copyText', { text: status.command }).then((result) => {
                if (result.ok) {
                  inform('Copied the command.');
                }
              });
            }}
          >
            Copy command
          </button>
        </div>
      ) : null}
      {preferences === null ? null : (
        <label className="mt-2 block text-neutral-400">
          Your editing preferences (Claude reads these before proposing)
          <textarea
            aria-label="Editing preferences"
            rows={3}
            maxLength={2000}
            placeholder="e.g. Quick cuts on the beat. Warm, natural colour. Never use shaky shots. Keep natural sound under music."
            className="mt-1 w-full rounded border border-neutral-700 bg-neutral-950 p-1.5 text-xs text-neutral-200"
            value={preferences}
            onChange={(event) => {
              setPreferences(event.target.value);
            }}
            onBlur={() => {
              void call('assistant:setPreferences', { text: preferences });
            }}
          />
        </label>
      )}
    </section>
  );
}
