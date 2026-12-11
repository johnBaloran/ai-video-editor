/** Local transcription (whisper.cpp): the speech models the app knows, and what's ready. */
import { z } from 'zod';

import { BinaryStatusSchema } from './ffmpeg';

export interface WhisperModel {
  readonly id: string;
  readonly label: string;
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** Published by the whisper.cpp project on Hugging Face (MIT); sizes and SHA-256 from there. */
export const WHISPER_MODELS: readonly WhisperModel[] = [
  {
    id: 'large-v3-turbo',
    label: 'large-v3-turbo — best accuracy, many languages',
    file: 'ggml-large-v3-turbo.bin',
    bytes: 1_624_555_275,
    sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69',
  },
  {
    id: 'small',
    label: 'small — good accuracy, many languages, faster',
    file: 'ggml-small.bin',
    bytes: 487_601_967,
    sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b',
  },
  {
    id: 'base.en',
    label: 'base.en — English only, fastest',
    file: 'ggml-base.en.bin',
    bytes: 147_964_211,
    sha256: 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002',
  },
];
export const DEFAULT_WHISPER_MODEL = 'large-v3-turbo';

export function modelUrl(model: WhisperModel): string {
  return `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${model.file}`;
}

export const WhisperModelIdSchema = z
  .string()
  .refine((id) => WHISPER_MODELS.some((model) => model.id === id), 'Unknown speech model');

export const TranscriptionStatusSchema = z
  .object({
    whisper: BinaryStatusSchema,
    /** Which model transcription uses, and whether it's on this Mac. */
    model: z.object({ id: z.string(), ready: z.boolean() }).readonly(),
  })
  .readonly();
export type TranscriptionStatus = z.infer<typeof TranscriptionStatusSchema>;
