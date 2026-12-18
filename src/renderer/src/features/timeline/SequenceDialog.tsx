import { useState } from 'react';
import type { ReactElement } from 'react';

import type { SequenceTimeline } from '../../../../shared/model/timeline';
import { FRAME_RATES, rationalEquals } from '../../../../shared/time';
import type { FrameRateLabel, Rational } from '../../../../shared/time';
import { applyEdit } from '../../state/actions';
import { setActiveSequence } from '../../state/store';

const FORMATS = [
  { label: '16:9 HD — 1920×1080', width: 1920, height: 1080 },
  { label: '16:9 4K — 3840×2160', width: 3840, height: 2160 },
  { label: '9:16 vertical — 1080×1920', width: 1080, height: 1920 },
  { label: '9:16 vertical 4K — 2160×3840', width: 2160, height: 3840 },
  { label: '4:5 portrait — 1080×1350', width: 1080, height: 1350 },
  { label: '1:1 square — 1080×1080', width: 1080, height: 1080 },
] as const;

const RATE_LABELS = Object.keys(FRAME_RATES).filter(
  (label): label is FrameRateLabel => label in FRAME_RATES,
);

function rateLabel(rate: Rational): FrameRateLabel {
  return RATE_LABELS.find((label) => rationalEquals(FRAME_RATES[label], rate)) ?? '30';
}

interface SequenceDialogProps {
  /** Editing this sequence, or creating a new one when undefined. */
  readonly editing: SequenceTimeline | undefined;
  readonly sequenceCount: number;
  /** Starting values for a new sequence. */
  readonly defaults: {
    readonly name: string;
    readonly frameRate: Rational;
    readonly size: { readonly width: number; readonly height: number };
  };
  /** The rate most of the footage was shot at, if known. */
  readonly footageLabel: FrameRateLabel | null;
  readonly onClose: () => void;
  /** After deleting, the sequence to show instead. */
  readonly fallbackId: string | undefined;
}

/** Create a sequence, or change one's name, size and frame rate. Every change is undoable. */
export function SequenceDialog({
  editing,
  sequenceCount,
  defaults,
  footageLabel,
  onClose,
  fallbackId,
}: SequenceDialogProps): ReactElement {
  const start = editing?.sequence;
  const [name, setName] = useState(start?.name ?? defaults.name);
  const [width, setWidth] = useState(start?.width ?? defaults.size.width);
  const [height, setHeight] = useState(start?.height ?? defaults.size.height);
  const [rate, setRate] = useState<FrameRateLabel>(
    rateLabel(start?.frameRate ?? defaults.frameRate),
  );
  const rateLocked = editing !== undefined && editing.clips.length > 0;
  const format = FORMATS.findIndex((f) => f.width === width && f.height === height);
  const valid =
    name.trim().length > 0 &&
    [width, height].every((v) => Number.isInteger(v) && v >= 16 && v <= 8192 && v % 2 === 0);

  const save = async (): Promise<void> => {
    if (editing === undefined) {
      const sequenceId = crypto.randomUUID();
      const created = await applyEdit({
        type: 'sequence.create',
        sequenceId,
        name: name.trim(),
        frameRate: FRAME_RATES[rate],
        width,
        height,
        trackIds: [
          crypto.randomUUID(),
          crypto.randomUUID(),
          crypto.randomUUID(),
          crypto.randomUUID(),
        ],
      });
      if (created) {
        setActiveSequence(sequenceId);
        onClose();
      }
      return;
    }
    const saved = await applyEdit({
      type: 'sequence.update',
      sequenceId: editing.sequence.id,
      name: name.trim(),
      width,
      height,
      ...(rateLocked ? {} : { frameRate: FRAME_RATES[rate] }),
    });
    if (saved) {
      onClose();
    }
  };

  const remove = async (): Promise<void> => {
    if (editing === undefined) {
      return;
    }
    const deleted = await applyEdit({ type: 'sequence.delete', sequenceId: editing.sequence.id });
    if (deleted) {
      if (fallbackId !== undefined) {
        setActiveSequence(fallbackId);
      }
      onClose();
    }
  };

  const field =
    'w-full rounded border border-neutral-700 bg-neutral-950 px-2 py-1 text-sm text-neutral-100';
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={editing === undefined ? 'New sequence' : 'Sequence settings'}
        className="w-96 rounded-lg border border-neutral-700 bg-neutral-900 p-4 shadow-2xl"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) {
            void save();
          }
        }}
      >
        <h2 className="mb-3 text-sm font-semibold text-neutral-100">
          {editing === undefined ? 'New sequence' : 'Sequence settings'}
        </h2>
        <label className="mb-3 block text-xs text-neutral-400">
          Name
          <input
            autoFocus
            className={field}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <label className="mb-3 block text-xs text-neutral-400">
          Format
          <select
            className={field}
            value={format === -1 ? 'custom' : String(format)}
            onChange={(event) => {
              const preset = FORMATS[Number(event.target.value)];
              if (preset !== undefined) {
                setWidth(preset.width);
                setHeight(preset.height);
              }
            }}
          >
            {FORMATS.map((preset, index) => (
              <option key={preset.label} value={String(index)}>
                {preset.label}
              </option>
            ))}
            <option value="custom">Custom</option>
          </select>
        </label>
        <div className="mb-3 flex gap-2">
          <label className="block flex-1 text-xs text-neutral-400">
            Width
            <input
              type="number"
              step={2}
              className={field}
              value={width}
              onChange={(event) => {
                setWidth(Number(event.target.value));
              }}
            />
          </label>
          <label className="block flex-1 text-xs text-neutral-400">
            Height
            <input
              type="number"
              step={2}
              className={field}
              value={height}
              onChange={(event) => {
                setHeight(Number(event.target.value));
              }}
            />
          </label>
        </div>
        <label className="mb-1 block text-xs text-neutral-400">
          Frame rate
          <select
            className={field}
            value={rate}
            disabled={rateLocked}
            onChange={(event) => {
              const next = RATE_LABELS.find((label) => label === event.target.value);
              if (next !== undefined) {
                setRate(next);
              }
            }}
          >
            {RATE_LABELS.map((label) => (
              <option key={label} value={label}>
                {label} fps{label === footageLabel ? ' — matches your footage' : ''}
              </option>
            ))}
          </select>
        </label>
        {footageLabel !== null && rate !== footageLabel && !rateLocked ? (
          <p role="alert" className="mb-1 text-[11px] text-amber-300">
            Most of your footage is {footageLabel} fps — at {rate} fps clips will drop or repeat
            frames.
          </p>
        ) : null}
        <p className="mb-4 text-[11px] text-neutral-500">
          {rateLocked
            ? 'The frame rate is fixed once a sequence has clips.'
            : 'Sizes must be even numbers.'}
        </p>
        <div className="flex items-center gap-2">
          {editing !== undefined ? (
            <button
              type="button"
              disabled={sequenceCount <= 1}
              title={sequenceCount <= 1 ? 'A project needs at least one sequence' : undefined}
              className="rounded px-2 py-1 text-xs text-red-300 hover:bg-red-950 disabled:opacity-40"
              onClick={() => {
                void remove();
              }}
            >
              Delete sequence
            </button>
          ) : null}
          <span className="flex-1" />
          <button
            type="button"
            className="rounded px-3 py-1 text-xs text-neutral-300 hover:bg-neutral-800"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!valid}
            className="rounded bg-sky-600 px-3 py-1 text-xs text-white hover:bg-sky-500 disabled:opacity-40"
          >
            {editing === undefined ? 'Create' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
