import { ClaudeCodeSettings } from './ClaudeCodeSettings';
import { FootageSettings } from './FootageSettings';
import { TranscriptionSettings } from './TranscriptionSettings';
import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import type { AiStatus } from '../../../../shared/ai/status';
import { call, inform, setSettingsOpen, useAppState } from '../../state/store';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

/** App settings (⌘,): the optional Claude assistant, its key and what it sends. */
export function SettingsDialog(): ReactElement | null {
  const open = useAppState((state) => state.settingsOpen);
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      void call('ai:getStatus', {}).then((result) => {
        if (result.ok) {
          setStatus(result.value);
        }
      });
    }
  }, [open]);

  if (!open) {
    return null;
  }
  const close = (): void => {
    setDraft(''); // never keep a typed key around once the window closes
    setSettingsOpen(false);
  };
  const saveKey = async (): Promise<void> => {
    setSaving(true);
    const result = await call('ai:saveKey', { key: draft });
    setSaving(false);
    if (result.ok) {
      setDraft('');
      setStatus(result.value);
      inform('Saved your Claude API key in the macOS Keychain.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          close();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="max-h-[calc(100vh-2rem)] w-[30rem] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border border-neutral-700 bg-neutral-900 p-4 shadow-xl"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-neutral-100">Settings</h2>
          <button type="button" className={button} onClick={close}>
            Done
          </button>
        </div>

        <section aria-label="AI assistant" className="text-xs text-neutral-300">
          <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
            AI assistant (optional)
          </h3>
          {status === null ? (
            <p className="text-neutral-500">Loading…</p>
          ) : (
            <>
              <label className="flex items-center gap-2 py-0.5">
                <input
                  type="checkbox"
                  checked={status.enabled}
                  onChange={(event) => {
                    const enabled = event.target.checked;
                    // Flip at once; put it back if saving the setting fails.
                    setStatus({ ...status, enabled });
                    void call('settings:update', { aiEnabled: enabled }).then((result) => {
                      if (!result.ok) {
                        setStatus({ ...status, enabled: !enabled });
                      }
                    });
                  }}
                />
                Use Claude for AI features
              </label>
              <p className="mt-0.5 mb-2 text-neutral-500">
                Everything else works without it. You need your own Anthropic API key.
              </p>

              {status.hasKey ? (
                <div className="flex items-center gap-2" data-testid="api-key-saved">
                  <span className="flex-1">
                    API key saved · ends in <span className="font-mono">…{status.hint}</span>
                  </span>
                  <button
                    type="button"
                    className={button}
                    onClick={() => {
                      void call('ai:removeKey', {}).then((result) => {
                        if (result.ok) {
                          setStatus(result.value);
                        }
                      });
                    }}
                  >
                    Remove key
                  </button>
                </div>
              ) : (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveKey();
                  }}
                >
                  <input
                    type="password"
                    aria-label="Claude API key"
                    placeholder="sk-ant-…"
                    autoComplete="off"
                    spellCheck={false}
                    className="flex-1 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 font-mono text-xs text-neutral-200"
                    value={draft}
                    onChange={(event) => {
                      setDraft(event.target.value);
                    }}
                  />
                  <button
                    type="submit"
                    className={button}
                    disabled={draft.trim().length === 0 || saving || !status.encryptionAvailable}
                  >
                    Save key
                  </button>
                </form>
              )}
              {status.encryptionAvailable ? (
                <p className="mt-1 text-neutral-500">
                  Stored encrypted with the macOS Keychain. It never leaves this Mac except to
                  authenticate with Anthropic, and is never shown again or written to logs.
                </p>
              ) : (
                <p className="mt-1 text-amber-400">
                  macOS can’t encrypt the key right now (Keychain unavailable), so it can’t be
                  saved.
                </p>
              )}

              <h4 className="mt-3 mb-1 font-semibold text-neutral-400">What gets sent to Claude</h4>
              <ul
                className="list-disc space-y-0.5 pl-4 text-neutral-400"
                aria-label="What gets sent"
              >
                <li>Nothing, unless AI is on and you use an AI feature.</li>
                <li>
                  Only what that feature needs — such as your request, clip names and lengths, shot
                  descriptions or transcripts, or a few still frames you’re shown first.
                </li>
                <li>Never your video files, your whole library or file locations on your Mac.</li>
                <li>Claude only suggests edits; you approve them before anything changes.</li>
              </ul>
            </>
          )}
        </section>
        <ClaudeCodeSettings />
        <TranscriptionSettings />
        <FootageSettings />
      </div>
    </div>
  );
}
