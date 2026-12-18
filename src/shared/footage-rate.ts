/** The frame rate most of the footage was shot at, as one of the rates sequences support. */
import { displaySize } from './model/media';
import type { MediaItem } from './model/media';
import { FRAME_RATES } from './time';
import type { FrameRateLabel } from './time';

/** The supported rate within 0.01 fps of this one (cameras report 29.97 several ways). */
export function supportedRate(fps: number): FrameRateLabel | null {
  const labels = Object.keys(FRAME_RATES).filter(
    (label): label is FrameRateLabel => label in FRAME_RATES,
  );
  return (
    labels.find((label) => {
      const rate = FRAME_RATES[label];
      return Math.abs(rate.num / rate.den - fps) < 0.01;
    }) ?? null
  );
}

/**
 * The rate most of the footage (videos, not references or stills) was shot at — by total length,
 * so one long clip outweighs a few short ones. Null when there's no footage or no supported rate.
 */
export function footageRate(media: readonly MediaItem[]): {
  readonly label: FrameRateLabel;
  readonly share: number;
} | null {
  const totals = new Map<FrameRateLabel, number>();
  let all = 0;
  for (const item of media) {
    const video = item.info.video;
    if (item.kind !== 'video' || item.role !== 'footage' || video === null) {
      continue;
    }
    const label = supportedRate(video.frameRate.num / video.frameRate.den);
    const length = Math.max(1, item.info.durationUs);
    all += length;
    if (label !== null) {
      totals.set(label, (totals.get(label) ?? 0) + length);
    }
  }
  const best = [...totals.entries()].sort((a, b) => b[1] - a[1])[0];
  return best === undefined || all === 0 ? null : { label: best[0], share: best[1] / all };
}

/**
 * The picture size most of the footage has (after rotation) — by total length, like the rate.
 * Null when there's no footage.
 */
export function footageSize(media: readonly MediaItem[]): {
  readonly width: number;
  readonly height: number;
} | null {
  const totals = new Map<string, { width: number; height: number; length: number }>();
  for (const item of media) {
    const video = item.info.video;
    if (item.kind !== 'video' || item.role !== 'footage' || video === null) {
      continue;
    }
    const size = displaySize(video);
    const key = `${String(size.width)}x${String(size.height)}`;
    const entry = totals.get(key) ?? { ...size, length: 0 };
    entry.length += Math.max(1, item.info.durationUs);
    totals.set(key, entry);
  }
  const best = [...totals.values()].sort((a, b) => b.length - a.length)[0];
  return best === undefined ? null : { width: best.width, height: best.height };
}
