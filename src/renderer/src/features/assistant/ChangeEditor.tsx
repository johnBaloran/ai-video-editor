import { useState } from 'react';
import type { ReactElement } from 'react';

import type { ProposalItem } from '../../../../shared/ai/proposal';

const button =
  'rounded border border-neutral-700 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-40';

/** Words for the number fields commands use. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  delta: 'Change (frames)',
  at: 'At frame',
  start: 'Start frame',
  duration: 'Length (frames)',
  opacity: 'Opacity',
};

/**
 * Changing a proposed value before approving: its number fields as inputs, or the whole command
 * as JSON. The app re-checks it with the rest of the proposal before accepting it.
 */
export function ChangeEditor({
  proposalId,
  item,
  onDone,
}: {
  readonly proposalId: string;
  readonly item: ProposalItem;
  readonly onDone: () => void;
}): ReactElement {
  const fix = item.command.type === 'transcript.fix' ? item.command : null;
  // A transcript fix's numbers say which words it changes — only its new text is editable.
  const numbers =
    fix === null
      ? Object.entries(item.command).filter(
          (entry): entry is [string, number] => typeof entry[1] === 'number',
        )
      : [];
  const [fixText, setFixText] = useState(fix?.text ?? '');
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(numbers.map(([key, value]) => [key, String(value)])),
  );
  const [json, setJson] = useState(JSON.stringify(item.command, null, 1));
  const [advanced, setAdvanced] = useState(numbers.length === 0 && fix === null);
  const [problem, setProblem] = useState<string | null>(null);

  const save = (): void => {
    let command: unknown;
    if (fix !== null) {
      command = { ...fix, text: fixText };
    } else if (advanced) {
      try {
        command = JSON.parse(json);
      } catch {
        setProblem('That isn’t valid JSON');
        return;
      }
    } else {
      const changed: Record<string, unknown> = { ...item.command };
      for (const [key] of numbers) {
        const value = Number(values[key]);
        if (!Number.isFinite(value)) {
          setProblem(`${FIELD_LABELS[key] ?? key} must be a number`);
          return;
        }
        changed[key] = value;
      }
      command = changed;
    }
    void window.api
      .invoke('assistant:editItem', { proposalId, itemId: item.id, command })
      .then((result) => {
        if (result.ok) {
          onDone();
        } else {
          setProblem(result.error.message);
        }
      });
  };

  return (
    <div
      className="mt-1 rounded border border-neutral-700 p-1.5"
      role="group"
      aria-label={`Edit change ${item.id}`}
    >
      {fix !== null ? (
        <label className="block text-neutral-400">
          Corrected text
          <input
            aria-label="Corrected text"
            maxLength={2000}
            className="mt-0.5 w-full rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-xs text-neutral-200"
            value={fixText}
            onChange={(event) => {
              setFixText(event.target.value);
            }}
          />
        </label>
      ) : advanced ? (
        <textarea
          aria-label="Change as JSON"
          className="h-28 w-full rounded border border-neutral-700 bg-neutral-950 p-1 font-mono text-[10px] text-neutral-200"
          value={json}
          spellCheck={false}
          onChange={(event) => {
            setJson(event.target.value);
          }}
        />
      ) : (
        numbers.map(([key]) => (
          <label key={key} className="flex items-center gap-2 py-0.5 text-neutral-400">
            <span className="w-28">{FIELD_LABELS[key] ?? key}</span>
            <input
              type="number"
              aria-label={FIELD_LABELS[key] ?? key}
              className="w-24 rounded border border-neutral-700 bg-neutral-950 px-1 py-0.5 text-xs text-neutral-200"
              value={values[key] ?? ''}
              onChange={(event) => {
                setValues({ ...values, [key]: event.target.value });
              }}
            />
          </label>
        ))
      )}
      {problem === null ? null : <p className="mt-1 text-amber-400">{problem}</p>}
      <div className="mt-1 flex gap-1.5">
        <button type="button" className={button} onClick={save}>
          Save
        </button>
        <button type="button" className={button} onClick={onDone}>
          Cancel
        </button>
        {numbers.length > 0 ? (
          <button
            type="button"
            className="ml-auto text-neutral-500 hover:text-neutral-300"
            onClick={() => {
              setAdvanced(!advanced);
            }}
          >
            {advanced ? 'Simple' : 'Advanced'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
