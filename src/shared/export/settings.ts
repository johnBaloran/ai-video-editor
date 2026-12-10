/**
 * Export settings and the presets the spec asks for (YouTube, Shorts, Reels, TikTok). The
 * picture size and frame rate default to the sequence's; a preset only suggests a size and a
 * bitrate, and the app warns rather than silently upscaling.
 */
import { z } from 'zod';

import { RationalSchema } from '../time';

export const VIDEO_CODECS = ['h264', 'hevc'] as const;
export const CONTAINERS = ['mp4', 'mov'] as const;

export const ExportSettingsSchema = z
  .object({
    /** Output picture size (even numbers, as encoders need). */
    width: z.number().int().min(16).max(7680).multipleOf(2),
    height: z.number().int().min(16).max(7680).multipleOf(2),
    frameRate: RationalSchema,
    videoCodec: z.enum(VIDEO_CODECS),
    /** Video bitrate in megabits per second. */
    videoMbps: z.number().min(1).max(400),
    audioKbps: z.number().int().min(64).max(512),
    sampleRate: z.union([z.literal(44_100), z.literal(48_000)]),
    container: z.enum(CONTAINERS),
  })
  .readonly();
export type ExportSettings = z.infer<typeof ExportSettingsSchema>;

/**
 * A text item's pictures for export, drawn by the app: `pngs[i]` shows from item frame
 * `frames[i]` until the next one (only frames where the text changes are drawn).
 */
export const TextFramesSchema = z
  .object({
    id: z.uuid(),
    frames: z.array(z.number().int().min(0)).min(1).max(20_000).readonly(),
    pngs: z.array(z.instanceof(Uint8Array)).min(1).max(20_000).readonly(),
  })
  .readonly()
  .refine((value) => value.frames.length === value.pngs.length, 'One picture per frame');
export type TextFrames = z.infer<typeof TextFramesSchema>;

export interface ExportPreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Output size for this preset; null keeps the sequence's own size. */
  readonly size: { readonly width: number; readonly height: number } | null;
  readonly videoCodec: (typeof VIDEO_CODECS)[number];
  readonly videoMbps: number;
  readonly audioKbps: number;
}

export const EXPORT_PRESETS: readonly ExportPreset[] = [
  {
    id: 'sequence',
    name: 'Match sequence',
    description: 'The sequence’s own size and frame rate, high quality H.264',
    size: null,
    videoCodec: 'h264',
    videoMbps: 20,
    audioKbps: 256,
  },
  {
    id: 'youtube-4k',
    name: 'YouTube 4K',
    description: '3840×2160, HEVC',
    size: { width: 3840, height: 2160 },
    videoCodec: 'hevc',
    videoMbps: 45,
    audioKbps: 320,
  },
  {
    id: 'youtube-1080',
    name: 'YouTube 1080p',
    description: '1920×1080, H.264',
    size: { width: 1920, height: 1080 },
    videoCodec: 'h264',
    videoMbps: 16,
    audioKbps: 320,
  },
  {
    id: 'shorts',
    name: 'YouTube Shorts',
    description: '1080×1920 vertical, H.264',
    size: { width: 1080, height: 1920 },
    videoCodec: 'h264',
    videoMbps: 16,
    audioKbps: 256,
  },
  {
    id: 'reels',
    name: 'Instagram Reels',
    description: '1080×1920 vertical, H.264',
    size: { width: 1080, height: 1920 },
    videoCodec: 'h264',
    videoMbps: 12,
    audioKbps: 256,
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    description: '1080×1920 vertical, H.264',
    size: { width: 1080, height: 1920 },
    videoCodec: 'h264',
    videoMbps: 10,
    audioKbps: 192,
  },
];

/** Settings for a preset applied to a sequence (frame rate always the sequence's). */
export function settingsFor(
  preset: ExportPreset,
  sequence: {
    readonly width: number;
    readonly height: number;
    readonly frameRate: z.infer<typeof RationalSchema>;
  },
): ExportSettings {
  const size = preset.size ?? { width: sequence.width, height: sequence.height };
  return {
    width: size.width,
    height: size.height,
    frameRate: sequence.frameRate,
    videoCodec: preset.videoCodec,
    videoMbps: preset.videoMbps,
    audioKbps: preset.audioKbps,
    sampleRate: 48_000,
    container: 'mp4',
  };
}

/** Warnings worth showing before exporting (none means good to go). */
export function exportWarnings(
  settings: ExportSettings,
  sequence: { readonly width: number; readonly height: number },
): string[] {
  const warnings: string[] = [];
  if (settings.width > sequence.width || settings.height > sequence.height) {
    warnings.push(
      `This is larger than the sequence (${String(sequence.width)}×${String(sequence.height)}): it will be upscaled, which adds no real detail.`,
    );
  }
  const outputShape = settings.width / settings.height;
  const sequenceShape = sequence.width / sequence.height;
  if (Math.abs(outputShape - sequenceShape) / sequenceShape > 0.01) {
    warnings.push(
      'The output’s shape differs from the sequence’s, so the picture will be letterboxed. Make a sequence in this shape to fill it.',
    );
  }
  return warnings;
}
