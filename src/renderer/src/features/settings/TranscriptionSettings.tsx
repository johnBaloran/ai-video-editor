import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import { VOCABULARY_MAX, WHISPER_MODELS } from '../../../../shared/transcription';
import type { TranscriptionStatus } from '../../../../shared/transcription';
import { call, useAppState } from '../../state/store';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

const gigabytes = (bytes: number): string =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${String(Math.round(bytes / 1e6))} MB`;

/** Settings › Transcription: whisper.cpp, which speech model, and getting it onto this Mac. */
export function TranscriptionSettings(): ReactElement {
  const [status, setStatus] = useState<TranscriptionStatus | null>(null);
  const [vocabulary, setVocabulary] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void call('transcription:getVocabulary', {}).then((result) => {
      if (live && result.ok) {
        setVocabulary(result.value);
      }
    });
    return () => {
      live = false;
    };
  }, []);
  const download = useAppState((state) =>
    state.jobs.find(
      (job) => job.kind === 'model' && (job.status === 'running' || job.status === 'queued'),
    ),
  );
  const downloading = download !== undefined;
  // Refresh on open and whenever a download starts or stops.
  useEffect(() => {
    let live = true;
    void call('transcription:getStatus', {}).then((result) => {
      if (live && result.ok) {
        setStatus(result.value);
      }
    });
    return () => {
      live = false;
    };
  }, [downloading]);

  if (status === null) {
    return <p className="text-xs text-neutral-500">Loading…</p>;
  }
  const model = WHISPER_MODELS.find((candidate) => candidate.id === status.model.id);
  return (
    <section aria-label="Transcription" className="mt-4 text-xs text-neutral-300">
      <h3 className="mb-1.5 text-[11px] font-semibold tracking-wide text-neutral-500 uppercase">
        Transcription (on this Mac)
      </h3>
      <p className="mb-1.5" data-testid="whisper-status">
        {status.whisper.found ? (
          <>whisper.cpp {status.whisper.version} found.</>
        ) : (
          <span className="text-amber-400">
            whisper.cpp not found. On macOS 14 or later: brew install whisper-cpp. On macOS 13,
            build it from source and put whisper-cli in ~/.local/bin.
          </span>
        )}
      </p>
      <label className="flex items-center gap-2 py-0.5 text-neutral-400">
        <span className="w-12">Model</span>
        <select
          aria-label="Speech model"
          className="flex-1 rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-xs text-neutral-200"
          value={status.model.id}
          disabled={downloading}
          onChange={(event) => {
            void call('transcription:setModel', { id: event.target.value }).then((result) => {
              if (result.ok) {
                setStatus(result.value);
              }
            });
          }}
        >
          {WHISPER_MODELS.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.label} ({gigabytes(candidate.bytes)})
            </option>
          ))}
        </select>
      </label>
      {downloading ? (
        <div className="mt-1.5" role="status">
          Downloading the speech model…{' '}
          {download.progress === null ? '' : `${String(Math.round(download.progress * 100))}%`}
          <progress
            className="ml-2 align-middle"
            max={1}
            value={download.progress ?? 0}
            aria-label="Download progress"
          />
          <button
            type="button"
            className={`${button} ml-2`}
            onClick={() => void call('jobs:cancel', { jobId: download.id })}
          >
            Cancel
          </button>
        </div>
      ) : status.model.ready ? (
        <div className="mt-1.5 flex items-center gap-2" data-testid="model-ready">
          <span className="flex-1">Speech model ready.</span>
          <button
            type="button"
            className={button}
            onClick={() => {
              void call('transcription:removeModel', {}).then((result) => {
                if (result.ok) {
                  setStatus(result.value);
                }
              });
            }}
          >
            Remove ({model === undefined ? '' : gigabytes(model.bytes)})
          </button>
        </div>
      ) : (
        <div className="mt-1.5">
          <p className="text-neutral-500">
            The speech model isn’t on this Mac yet. Downloading it is a one-time{' '}
            {model === undefined ? '' : gigabytes(model.bytes)} download from huggingface.co,
            checked against its published fingerprint. After that, transcription works offline and
            your audio never leaves this Mac.
          </p>
          <div className="mt-1.5 flex gap-1.5">
            <button
              type="button"
              className={button}
              onClick={() => void call('transcription:downloadModel', {})}
            >
              Download ({model === undefined ? '' : gigabytes(model.bytes)})
            </button>
            <button
              type="button"
              className={button}
              onClick={() => {
                void call('transcription:chooseModelFile', {}).then((result) => {
                  if (result.ok) {
                    setStatus(result.value);
                  }
                });
              }}
            >
              Choose file…
            </button>
          </div>
        </div>
      )}
      {vocabulary === null ? null : (
        <label className="mt-2 block text-neutral-400">
          Names, places and slang (helps Whisper spell them, any language)
          <textarea
            aria-label="Transcription vocabulary"
            rows={2}
            maxLength={VOCABULARY_MAX}
            placeholder="e.g. Lisbon, Belém, kuya, ate, Jollibee, Osmo"
            className="mt-1 w-full rounded border border-neutral-700 bg-neutral-950 p-1.5 text-xs text-neutral-200"
            value={vocabulary}
            onChange={(event) => {
              setVocabulary(event.target.value);
            }}
            onBlur={() => {
              void call('transcription:setVocabulary', { text: vocabulary });
            }}
          />
        </label>
      )}
    </section>
  );
}
