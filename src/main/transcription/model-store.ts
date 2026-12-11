/**
 * Speech models in the app's data folder (shared by every project). The one network download
 * besides Claude, and only when the user clicks: streamed to a .partial file, checked for size
 * and SHA-256 before it's kept; anything else is deleted.
 */
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { modelUrl, WHISPER_MODELS } from '../../shared/transcription';
import type { WhisperModel } from '../../shared/transcription';

export function findModel(id: string): WhisperModel | undefined {
  return WHISPER_MODELS.find((model) => model.id === id);
}

export class ModelStore {
  constructor(
    private readonly dir: string,
    private readonly send: typeof fetch = fetch,
    private readonly known: readonly WhisperModel[] = WHISPER_MODELS,
  ) {}

  path(model: WhisperModel): string {
    return join(this.dir, model.file);
  }

  /** Present with the right size (its fingerprint was checked when it arrived). */
  ready(model: WhisperModel): boolean {
    const path = this.path(model);
    return existsSync(path) && statSync(path).size === model.bytes;
  }

  async download(
    model: WhisperModel,
    signal: AbortSignal,
    onProgress: (fraction: number) => void,
  ): Promise<Result<void>> {
    mkdirSync(this.dir, { recursive: true });
    const partial = `${this.path(model)}.partial`;
    rmSync(partial, { force: true });
    try {
      let response: Response;
      try {
        response = await this.send(modelUrl(model), { signal, redirect: 'follow' });
      } catch {
        return signal.aborted
          ? err(appError('CANCELLED', 'Download cancelled'))
          : err(
              appError('INTERNAL', 'Couldn’t reach Hugging Face — check your internet connection'),
            );
      }
      if (!response.ok || response.body === null) {
        return err(
          appError('INTERNAL', `The model download failed (HTTP ${String(response.status)})`),
        );
      }
      const hash = createHash('sha256');
      const out = createWriteStream(partial);
      let received = 0;
      const reader = response.body.getReader();
      try {
        for (;;) {
          const next: { readonly done: boolean; readonly value?: unknown } = await reader.read();
          if (next.done) {
            break;
          }
          const value = next.value;
          if (!(value instanceof Uint8Array)) {
            return err(appError('INTERNAL', 'The download sent something unexpected'));
          }
          hash.update(value);
          received += value.length;
          if (received > model.bytes) {
            return err(appError('INTERNAL', 'The download was larger than the model should be'));
          }
          if (!out.write(value)) {
            await new Promise<void>((resolve) => {
              out.once('drain', () => {
                resolve();
              });
            });
          }
          onProgress(received / model.bytes);
        }
      } catch {
        return signal.aborted
          ? err(appError('CANCELLED', 'Download cancelled'))
          : err(appError('INTERNAL', 'The download was interrupted — try again'));
      } finally {
        await new Promise<void>((resolve) => {
          out.end(() => {
            resolve();
          });
        });
      }
      if (received !== model.bytes || hash.digest('hex') !== model.sha256) {
        return err(
          appError(
            'INTERNAL',
            'The downloaded model didn’t match its fingerprint, so it was deleted',
          ),
        );
      }
      renameSync(partial, this.path(model));
      return ok(undefined);
    } finally {
      rmSync(partial, { force: true });
    }
  }

  /** Copies in a model the user downloaded themselves, if it's one we know (by size and SHA-256). */
  async adopt(source: string, signal: AbortSignal): Promise<Result<WhisperModel>> {
    const size = statSync(source).size;
    const model = this.known.find((candidate) => candidate.bytes === size);
    if (model === undefined) {
      return err(appError('VALIDATION', 'That isn’t one of the speech models the app knows'));
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(source, { signal })) {
      hash.update(chunk instanceof Buffer ? chunk : Buffer.from(String(chunk)));
    }
    if (hash.digest('hex') !== model.sha256) {
      return err(
        appError('VALIDATION', 'That file doesn’t match the published model, so it wasn’t used'),
      );
    }
    mkdirSync(this.dir, { recursive: true });
    const partial = `${this.path(model)}.partial`;
    await new Promise<void>((resolve, reject) => {
      createReadStream(source)
        .pipe(createWriteStream(partial))
        .on('finish', resolve)
        .on('error', reject);
    });
    renameSync(partial, this.path(model));
    return ok(model);
  }

  remove(model: WhisperModel): void {
    rmSync(this.path(model), { force: true });
  }
}
