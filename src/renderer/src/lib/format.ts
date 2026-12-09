/** Display formatting. Pure functions; no React. */
import type { MediaItem } from '../../../shared/model/media';
import { displaySize } from '../../../shared/model/media';
import type { Rational } from '../../../shared/time';

/** 83_500_000 µs → "1:23"; over an hour → "1:02:03". */
export function formatDuration(micros: number): string {
  const totalSeconds = Math.floor(micros / 1_000_000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const ss = seconds.toString().padStart(2, '0');
  return hours > 0
    ? `${String(hours)}:${minutes.toString().padStart(2, '0')}:${ss}`
    : `${String(minutes)}:${ss}`;
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit] ?? 'B'}`;
}

/** {30000, 1001} → "29.97"; {25, 1} → "25". */
export function formatFrameRate(rate: Rational): string {
  const fps = rate.num / rate.den;
  return Number.isInteger(fps) ? String(fps) : fps.toFixed(3).replace(/\.?0+$/, '');
}

export function formatResolution(item: MediaItem): string {
  if (item.info.video === null) {
    return '—';
  }
  const { width, height } = displaySize(item.info.video);
  return `${String(width)}×${String(height)}`;
}

export function formatDate(iso: string | null): string {
  if (iso === null) {
    return '—';
  }
  return new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatCodec(item: MediaItem): string {
  const video = item.info.video;
  if (video !== null) {
    const depth =
      video.bitDepth !== null && video.bitDepth > 8 ? ` ${String(video.bitDepth)}-bit` : '';
    return `${video.codec.toUpperCase()}${depth}${video.hdr ? ' HDR' : ''}`;
  }
  return item.info.audio?.codec.toUpperCase() ?? '—';
}
