import { useState } from 'react';
import type { ReactElement } from 'react';

import {
  CONTAINERS,
  EXPORT_PRESETS,
  exportWarnings,
  settingsFor,
  VIDEO_CODECS,
} from '../../../../shared/export/settings';
import type { ExportSettings } from '../../../../shared/export/settings';
import { changingFrames } from '../../../../shared/text/animation';
import { sequenceDuration } from '../../../../shared/timeline/invariants';
import { renderTextFrames } from '../text/draw-text';
import { activeSequence, call, inform, setExportOpen, useAppState } from '../../state/store';

const field =
  'rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-xs text-neutral-200';
const label = 'flex items-center justify-between gap-3 py-1 text-xs text-neutral-400';

/** Export settings for the open sequence: a preset, then any detail; the file is chosen next. */
export function ExportDialog(): ReactElement | null {
  const open = useAppState((state) => state.exportOpen);
  const sequence = useAppState(activeSequence);
  const [presetId, setPresetId] = useState('sequence');
  const [settings, setSettings] = useState<ExportSettings | null>(null);
  const [preparing, setPreparing] = useState(false);
  if (!open || sequence === undefined) {
    return null;
  }
  const preset = EXPORT_PRESETS.find((candidate) => candidate.id === presetId) ?? EXPORT_PRESETS[0];
  const base = sequence.sequence;
  const current = settings ?? (preset === undefined ? null : settingsFor(preset, base));
  if (current === null) {
    return null;
  }
  const warnings = exportWarnings(current, base);
  const close = (): void => {
    setExportOpen(false);
    setSettings(null);
  };
  const set = (changes: Partial<ExportSettings>): void => {
    setSettings({ ...current, ...changes });
  };
  const even = (value: number): number => Math.max(16, Math.round(value / 2) * 2);
  const seconds = sequenceDuration(sequence) * (base.frameRate.den / base.frameRate.num);
  const sizeMb = (seconds * (current.videoMbps * 1000 + current.audioKbps)) / 8 / 1000;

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
        aria-label="Export"
        className="w-[420px] rounded-lg border border-neutral-700 bg-neutral-900 p-4 shadow-2xl"
      >
        <h2 className="mb-2 text-sm font-semibold text-neutral-100">Export “{base.name}”</h2>
        <label className={label}>
          Preset
          <select
            aria-label="Preset"
            className={field}
            value={presetId}
            onChange={(event) => {
              const next = EXPORT_PRESETS.find((candidate) => candidate.id === event.target.value);
              if (next !== undefined) {
                setPresetId(next.id);
                setSettings(settingsFor(next, base));
              }
            }}
          >
            {EXPORT_PRESETS.map((candidate) => (
              <option key={candidate.id} value={candidate.id} title={candidate.description}>
                {candidate.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Size
          <span className="flex items-center gap-1">
            <input
              aria-label="Width"
              type="number"
              className={`${field} w-20`}
              value={current.width}
              onChange={(event) => {
                set({ width: even(Number(event.target.value)) });
              }}
            />
            ×
            <input
              aria-label="Height"
              type="number"
              className={`${field} w-20`}
              value={current.height}
              onChange={(event) => {
                set({ height: even(Number(event.target.value)) });
              }}
            />
          </span>
        </label>
        <div className={label}>
          Frame rate
          <span className="font-mono text-neutral-200">
            {(base.frameRate.num / base.frameRate.den).toFixed(3).replace(/\.?0+$/, '')} fps
          </span>
        </div>
        <label className={label}>
          Video
          <span className="flex items-center gap-1">
            <select
              aria-label="Codec"
              className={field}
              value={current.videoCodec}
              onChange={(event) => {
                const codec = VIDEO_CODECS.find((value) => value === event.target.value);
                if (codec !== undefined) {
                  set({ videoCodec: codec });
                }
              }}
            >
              <option value="h264">H.264</option>
              <option value="hevc">HEVC (H.265)</option>
            </select>
            <input
              aria-label="Video bitrate"
              type="number"
              min={1}
              max={400}
              className={`${field} w-16`}
              value={current.videoMbps}
              onChange={(event) => {
                set({ videoMbps: Math.min(400, Math.max(1, Number(event.target.value))) });
              }}
            />
            Mb/s
          </span>
        </label>
        <label className={label}>
          Sound
          <span className="flex items-center gap-1">
            <select
              aria-label="Audio bitrate"
              className={field}
              value={current.audioKbps}
              onChange={(event) => {
                set({ audioKbps: Number(event.target.value) });
              }}
            >
              {[128, 192, 256, 320].map((kbps) => (
                <option key={kbps} value={kbps}>
                  AAC {kbps} kb/s
                </option>
              ))}
            </select>
            <select
              aria-label="Sample rate"
              className={field}
              value={current.sampleRate}
              onChange={(event) => {
                set({ sampleRate: event.target.value === '44100' ? 44_100 : 48_000 });
              }}
            >
              <option value="48000">48 kHz</option>
              <option value="44100">44.1 kHz</option>
            </select>
          </span>
        </label>
        <label className={label}>
          File
          <select
            aria-label="Container"
            className={field}
            value={current.container}
            onChange={(event) => {
              const container = CONTAINERS.find((value) => value === event.target.value);
              if (container !== undefined) {
                set({ container });
              }
            }}
          >
            <option value="mp4">MP4</option>
            <option value="mov">QuickTime (MOV)</option>
          </select>
        </label>
        <p className="mt-1 text-[11px] text-neutral-500">
          About {sizeMb < 1 ? '<1' : Math.round(sizeMb)} MB for {seconds.toFixed(1)} s.
        </p>
        {warnings.map((warning) => (
          <p key={warning} className="mt-1 text-[11px] text-amber-400" role="note">
            {warning}
          </p>
        ))}
        <div className="mt-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            className="rounded px-3 py-1 text-neutral-300 hover:bg-neutral-800"
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="button"
            className="rounded bg-sky-600 px-3 py-1 text-white hover:bg-sky-500"
            disabled={preparing}
            onClick={() => {
              setPreparing(true);
              // Text is drawn by the app (as in the preview), only the frames that change.
              void Promise.all(
                sequence.texts.map(async (item) => {
                  const frames = [...changingFrames(item)].sort((a, b) => a - b);
                  return {
                    id: item.id,
                    frames,
                    pngs: await renderTextFrames(item, frames, base.width, base.height),
                  };
                }),
              )
                .then((texts) =>
                  call('export:start', { sequenceId: base.id, settings: current, texts }),
                )
                .then((result) => {
                  setPreparing(false);
                  if (result.ok && result.value !== null) {
                    close();
                    inform('Exporting — progress is in Background tasks.');
                  }
                });
            }}
          >
            {preparing ? 'Preparing…' : 'Export…'}
          </button>
        </div>
      </div>
    </div>
  );
}
