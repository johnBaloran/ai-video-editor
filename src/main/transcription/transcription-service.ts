/** Local transcription's setup: whisper-cli, the chosen speech model, and getting it. */
import { appError } from '../../shared/errors';
import type { BinaryStatus } from '../../shared/ffmpeg';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { DEFAULT_WHISPER_MODEL } from '../../shared/transcription';
import type { TranscriptionStatus, WhisperModel } from '../../shared/transcription';
import type { JobQueue } from '../jobs/job-queue';
import { findModel } from './model-store';
import type { ModelStore } from './model-store';
import { findWhisper, whisperDirs } from './whisper-discovery';

export interface TranscriptionDeps {
  readonly models: ModelStore;
  readonly jobs: JobQueue;
  readonly modelId: () => string | undefined;
  readonly setModelId: (id: string) => void;
  /** Automated tests only: a stand-in whisper-cli, which counts as ready with any model. */
  readonly testWhisper?: string;
}

export class TranscriptionService {
  private whisper: Promise<BinaryStatus> | null = null;

  constructor(private readonly deps: TranscriptionDeps) {}

  model(): WhisperModel {
    return (
      findModel(this.deps.modelId() ?? DEFAULT_WHISPER_MODEL) ??
      findModel(DEFAULT_WHISPER_MODEL) ??
      fallback()
    );
  }

  async status(): Promise<TranscriptionStatus> {
    const stand = this.deps.testWhisper;
    if (stand !== undefined) {
      return {
        whisper: { found: true, path: stand, version: 'test' },
        model: { id: this.model().id, ready: true },
      };
    }
    this.whisper ??= findWhisper(whisperDirs(process.env['PATH']));
    const whisper = await this.whisper;
    if (!whisper.found) {
      this.whisper = null; // look again next time (it may have been installed meanwhile)
    }
    const model = this.model();
    return { whisper, model: { id: model.id, ready: this.deps.models.ready(model) } };
  }

  /** whisper-cli's path and the model's, when both are ready. */
  async tools(): Promise<Result<{ whisper: string; model: string; modelId: string }>> {
    const status = await this.status();
    if (!status.whisper.found) {
      return err(
        appError('NOT_FOUND', 'Transcription needs whisper.cpp — see Settings › Transcription'),
      );
    }
    const model = this.model();
    if (this.deps.testWhisper !== undefined) {
      return ok({ whisper: this.deps.testWhisper, model: '/dev/null', modelId: 'test' });
    }
    if (!this.deps.models.ready(model)) {
      return err(
        appError('NOT_FOUND', 'Download the speech model in Settings › Transcription first'),
      );
    }
    return ok({
      whisper: status.whisper.path,
      model: this.deps.models.path(model),
      modelId: model.id,
    });
  }

  setModel(id: string): Promise<TranscriptionStatus> {
    if (findModel(id) !== undefined) {
      this.deps.setModelId(id);
    }
    return this.status();
  }

  /** Queues the chosen model's download (the user clicked Download). */
  download(): void {
    const model = this.model();
    this.deps.jobs.enqueue({
      kind: 'model',
      key: `model:${model.id}`,
      label: `Downloading speech model · ${model.id}`,
      run: async (context) =>
        this.deps.models.download(model, context.signal, (fraction) => {
          context.progress(fraction);
        }),
    });
  }

  async adopt(path: string): Promise<Result<TranscriptionStatus>> {
    const adopted = await this.deps.models.adopt(path, new AbortController().signal);
    if (!adopted.ok) {
      return adopted;
    }
    this.deps.setModelId(adopted.value.id);
    return ok(await this.status());
  }

  remove(): Promise<TranscriptionStatus> {
    this.deps.models.remove(this.model());
    return this.status();
  }
}

function fallback(): never {
  throw new Error('The default speech model is missing from the model list');
}
