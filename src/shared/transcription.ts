/** Local transcription (whisper.cpp): the speech models the app knows, and what's ready. */
import { z } from 'zod';

import { BinaryStatusSchema } from './ffmpeg';

/** What a clip is spoken in, for transcription. Taglish: Tagalog and English mixed. */
export const TRANSCRIPTION_LANGUAGES = ['auto', 'en', 'tl', 'taglish'] as const;
export const TranscriptionLanguageSchema = z.enum(TRANSCRIPTION_LANGUAGES);
export type TranscriptionLanguage = z.infer<typeof TranscriptionLanguageSchema>;

export const LANGUAGE_LABELS: Readonly<Record<TranscriptionLanguage, string>> = {
  auto: 'Auto',
  en: 'English',
  tl: 'Tagalog',
  taglish: 'Taglish',
};

/** Names, places and slang to help Whisper spell them (an app setting). */
export const VOCABULARY_MAX = 600;

/**
 * Whisper's language and starting hint for a clip. Taglish runs in Tagalog mode with a hint that
 * the speech switches between Tagalog and English; the vocabulary is added for any language.
 */
export function whisperLanguage(
  language: TranscriptionLanguage,
  vocabulary: string,
): { readonly language: string; readonly prompt: string | null } {
  const words = vocabulary.replace(/\s+/g, ' ').trim().slice(0, VOCABULARY_MAX);
  const parts = [
    language === 'taglish'
      ? 'Vlog sa Taglish: nagpapalit-palit ng Tagalog at English sa iisang pangungusap. Mixed Tagalog and English.'
      : null,
    words === '' ? null : `Names and words: ${words}.`,
  ].filter((part) => part !== null);
  return {
    language: language === 'taglish' ? 'tl' : language,
    prompt: parts.length === 0 ? null : parts.join(' '),
  };
}

/** English-only models can't transcribe Tagalog. */
export function modelSupports(modelId: string, language: TranscriptionLanguage): boolean {
  return !modelId.endsWith('.en') || language === 'en' || language === 'auto';
}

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
    // The same model stored with 5-bit weights: about a third of the size, nearly the same accuracy.
    id: 'large-v3-turbo-q5_0',
    label: 'large-v3-turbo, compressed — great accuracy, many languages, a third of the size',
    file: 'ggml-large-v3-turbo-q5_0.bin',
    bytes: 574_041_195,
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
  },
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
export const DEFAULT_WHISPER_MODEL = 'large-v3-turbo-q5_0';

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
