import { LanguagePicker } from './LanguagePicker';
import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';

import type { MediaItem } from '../../../../shared/model/media';
import { isFiller, msToFrame, sentences, whisperText } from '../../../../shared/transcript';
import { call, inform, setSettingsOpen, showInSource, useAppState } from '../../state/store';
import { useTranscript } from './analysis-data';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

/** What a clip says, word by word: click a word to see that moment; export as text or subtitles. */
export function TranscriptSection({ item }: { readonly item: MediaItem }): ReactElement | null {
  const derived = item.derived.transcript;
  const transcript = useTranscript(item);
  const projectRate = useAppState((state) => state.project?.settings.frameRate);
  const job = useAppState((state) =>
    state.jobs.find(
      (candidate) =>
        candidate.kind === 'transcript' &&
        (candidate.status === 'running' || candidate.status === 'queued') &&
        candidate.label.endsWith(item.fileName),
    ),
  );
  const [ready, setReady] = useState<boolean | null>(null);
  /** The sentence being corrected (its first word's index). */
  const [editing, setEditing] = useState<number | null>(null);
  const settingsOpen = useAppState((state) => state.settingsOpen);
  useEffect(() => {
    if (settingsOpen) {
      return undefined;
    }
    let live = true;
    void call('transcription:getStatus', {}).then((result) => {
      if (live && result.ok) {
        setReady(result.value.whisper.found && result.value.model.ready);
      }
    });
    return () => {
      live = false;
    };
  }, [settingsOpen]);

  if (item.info.audio === null) {
    return null;
  }
  const rate = item.info.video?.frameRate ?? projectRate;
  const busy = job !== undefined || derived?.status === 'pending';
  const transcribe = (): void => {
    void call('media:transcribe', { mediaIds: [item.id] });
  };
  const exportAs = (format: 'txt' | 'srt'): void => {
    void call('transcript:export', { mediaId: item.id, format }).then((result) => {
      if (result.ok && result.value) {
        inform(format === 'srt' ? 'Exported the subtitles.' : 'Exported the transcript.');
      }
    });
  };

  return (
    <section className="border-t border-neutral-800 px-3 py-2" aria-label="Transcript">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
          Transcript
        </h3>
        {ready === true && !busy ? (
          <button
            type="button"
            className={button}
            title={
              derived?.status === 'ready'
                ? 'Transcribe again (replaces any corrections, yours and Claude’s)'
                : undefined
            }
            onClick={transcribe}
          >
            {derived?.status === 'ready' ? 'Transcribe again' : 'Transcribe'}
          </button>
        ) : null}
      </div>
      <LanguagePicker items={[item]} />
      {busy ? (
        <p className="text-xs text-neutral-500" role="status">
          Transcribing on this Mac…{' '}
          {job?.progress === null || job === undefined
            ? ''
            : `${String(Math.round(job.progress * 100))}%`}
        </p>
      ) : derived?.status === 'failed' ? (
        <p className="text-xs text-amber-400">
          Couldn’t transcribe it: {derived.error ?? 'unknown error'}
        </p>
      ) : transcript !== null && rate !== undefined ? (
        <>
          {transcript.words.length === 0 ? (
            <p className="text-xs text-neutral-500">No speech found.</p>
          ) : (
            <div
              className="max-h-64 space-y-1 overflow-y-auto text-xs leading-relaxed text-neutral-200"
              aria-label="Transcript text"
            >
              {sentences(transcript.words).map((sentence, sentenceIndex) =>
                editing === sentence.start ? (
                  <input
                    key={sentence.from}
                    aria-label="Corrected sentence"
                    autoFocus
                    defaultValue={sentence.text}
                    maxLength={2000}
                    className="w-full rounded border border-sky-600 bg-neutral-950 px-1 py-0.5 text-xs text-neutral-100"
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        setEditing(null);
                      } else if (event.key === 'Enter') {
                        event.currentTarget.blur();
                      }
                    }}
                    onBlur={(event) => {
                      const text = event.target.value;
                      setEditing(null);
                      if (text.trim() !== sentence.text) {
                        void call('transcript:correct', {
                          mediaId: item.id,
                          start: sentence.start,
                          count: sentence.count,
                          text,
                        });
                      }
                    }}
                  />
                ) : (
                  <p key={sentence.from} className="group">
                    {transcript.words
                      .slice(sentence.start, sentence.start + sentence.count)
                      .some((word) => word.edited !== undefined) ? (
                      <span
                        className="mr-1 rounded bg-neutral-800 px-1 text-[9px] text-neutral-400"
                        title={`Corrected — Whisper heard: “${whisperText(transcript, sentence.start, sentence.count) ?? ''}”`}
                      >
                        {transcript.words
                          .slice(sentence.start, sentence.start + sentence.count)
                          .some((word) => word.edited === 'hand')
                          ? 'you'
                          : 'Claude'}
                      </span>
                    ) : null}
                    {transcript.words
                      .slice(sentence.start, sentence.start + sentence.count)
                      .map((word, index) => (
                        <span key={`${String(word.from)}-${String(index)}`}>
                          {index === 0 ? null : ' '}
                          <button
                            type="button"
                            className={`rounded px-0.5 hover:bg-sky-900/60 ${isFiller(word.text) ? 'text-neutral-500' : ''}`}
                            title="Show this moment in the Source viewer"
                            onClick={() => {
                              showInSource(item.id, msToFrame(word.from, rate, 'floor'));
                            }}
                          >
                            {word.text}
                          </button>
                        </span>
                      ))}{' '}
                    <button
                      type="button"
                      aria-label={`Correct sentence ${String(sentenceIndex + 1)}`}
                      title="Correct this sentence"
                      className="px-0.5 text-neutral-600 opacity-0 group-hover:opacity-100 hover:text-white focus:opacity-100"
                      onClick={() => {
                        setEditing(sentence.start);
                      }}
                    >
                      ✎
                    </button>
                    {whisperText(transcript, sentence.start, sentence.count) === null ? null : (
                      <button
                        type="button"
                        aria-label={`Restore Whisper’s version of sentence ${String(sentenceIndex + 1)}`}
                        title="Go back to what Whisper heard"
                        className="px-0.5 text-neutral-600 opacity-0 group-hover:opacity-100 hover:text-white focus:opacity-100"
                        onClick={() => {
                          void call('transcript:restore', {
                            mediaId: item.id,
                            start: sentence.start,
                            count: sentence.count,
                          });
                        }}
                      >
                        ↺
                      </button>
                    )}
                  </p>
                ),
              )}
            </div>
          )}
          <div className="mt-1.5 flex gap-1.5">
            <button
              type="button"
              className={button}
              onClick={() => {
                exportAs('txt');
              }}
            >
              Export text…
            </button>
            <button
              type="button"
              className={button}
              onClick={() => {
                exportAs('srt');
              }}
            >
              Export subtitles…
            </button>
          </div>
        </>
      ) : ready === false ? (
        <div className="text-xs text-neutral-500">
          <p>Transcribe speech on this Mac with whisper.cpp — set it up in Settings first.</p>
          <button
            type="button"
            className={`${button} mt-1`}
            onClick={() => {
              setSettingsOpen(true);
            }}
          >
            Open Settings
          </button>
        </div>
      ) : (
        <p className="text-xs text-neutral-500">
          Turns what’s said into text, word by word, on this Mac — search it, jump to any word, or
          export subtitles.
        </p>
      )}
    </section>
  );
}
