/**
 * URLs for the app's private `ave-media:` scheme. The renderer never sees file paths for media
 * bytes; it asks for an asset by media id and the main process resolves it within the open
 * project (main/media/media-protocol.ts).
 */
import { z } from 'zod';

export const MEDIA_SCHEME = 'ave-media';

/**
 * `analysis` serves a reference's contact sheet; `denoised` a clip's cleaned-up sound; `mask`
 * its person masks and pose.
 */
export const MEDIA_ASSETS = [
  'source',
  'proxy',
  'thumbnail',
  'filmstrip',
  'waveform',
  'analysis',
  'denoised',
  'mask',
  'shots',
  /** The contact sheet of a clip's shot key frames (beside its `shots` analysis). */
  'shotsheet',
  'transcript',
] as const;
export const MediaAssetSchema = z.enum(MEDIA_ASSETS);
export type MediaAsset = z.infer<typeof MediaAssetSchema>;

/** `version` changes when an asset is regenerated, so caches never show stale images. */
export function mediaUrl(asset: MediaAsset, mediaId: string, version?: string): string {
  const query = version === undefined ? '' : `?v=${encodeURIComponent(version)}`;
  return `${MEDIA_SCHEME}://${asset}/${encodeURIComponent(mediaId)}${query}`;
}

export interface ParsedMediaUrl {
  readonly asset: MediaAsset;
  readonly mediaId: string;
}

export function parseMediaUrl(url: string): ParsedMediaUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${MEDIA_SCHEME}:`) {
    return null;
  }
  const asset = MediaAssetSchema.safeParse(parsed.hostname);
  const mediaId = z.uuid().safeParse(decodeURIComponent(parsed.pathname.replace(/^\//, '')));
  return asset.success && mediaId.success ? { asset: asset.data, mediaId: mediaId.data } : null;
}
