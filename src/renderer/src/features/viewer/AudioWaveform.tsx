import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import { mediaUrl } from '../../../../shared/media-urls';
import type { MediaItem } from '../../../../shared/model/media';

interface AudioWaveformProps {
  readonly item: MediaItem;
  /** Playhead position, 0–1. */
  readonly position: number;
  readonly onSeek: (fraction: number) => void;
}

/** Draws the cached waveform peaks (one byte per 10 ms) with a playhead. */
export function AudioWaveform({ item, position, onSeek }: AudioWaveformProps): ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<Uint8Array | null>(null);
  const waveform = item.derived.waveform;

  useEffect(() => {
    if (waveform?.status !== 'ready') {
      return undefined;
    }
    let active = true;
    void fetch(mediaUrl('waveform', item.id, waveform.version))
      .then((response) => (response.ok ? response.arrayBuffer() : null))
      .then((buffer) => {
        if (active && buffer !== null) {
          setPeaks(new Uint8Array(buffer));
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [item.id, waveform?.status, waveform?.version]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (canvas === null || context === null || context === undefined) {
      return;
    }
    const { width, height } = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.scale(ratio, ratio);
    context.clearRect(0, 0, width, height);

    if (peaks !== null && peaks.length > 0) {
      context.fillStyle = '#38bdf8';
      const mid = height / 2;
      for (let x = 0; x < width; x++) {
        const from = Math.floor((x / width) * peaks.length);
        const to = Math.max(from + 1, Math.floor(((x + 1) / width) * peaks.length));
        let peak = 0;
        for (let index = from; index < to; index++) {
          peak = Math.max(peak, peaks[index] ?? 0);
        }
        const bar = Math.max(1, (peak / 255) * mid * 0.95);
        context.fillRect(x, mid - bar, 1, bar * 2);
      }
    }
    context.fillStyle = '#f5f5f5';
    context.fillRect(Math.round(position * width), 0, 1, height);
  }, [peaks, position]);

  return (
    <canvas
      ref={canvasRef}
      aria-label="Audio waveform"
      className="h-40 w-full cursor-pointer"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onSeek(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)));
      }}
    />
  );
}
