/**
 * Asks the renderer's mask worker to process a batch of frames and waits for the answer. The
 * renderer replies through the validated `masks:result` channel.
 */
import { randomUUID } from 'node:crypto';

import { appError } from '../../shared/errors';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';

export interface MaskBatch {
  readonly width: number;
  readonly height: number;
  readonly frames: readonly Uint8Array[];
  readonly timestampsMs: readonly number[];
}

export interface MaskBatchResult {
  readonly masks: readonly Uint8Array[];
  readonly landmarks: readonly (readonly number[] | null)[];
}

/** Long enough for a slow first batch (the model loads); a stuck window still fails. */
const TIMEOUT_MS = 120_000;

export class MaskBridge {
  private readonly pending = new Map<
    string,
    { resolve: (result: Result<MaskBatchResult>) => void; timer: NodeJS.Timeout }
  >();

  constructor(
    private readonly send: (request: MaskBatch & { readonly requestId: string }) => boolean,
  ) {}

  segment(batch: MaskBatch): Promise<Result<MaskBatchResult>> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve(err(appError('INTERNAL', 'The app window stopped answering while making masks')));
      }, TIMEOUT_MS);
      this.pending.set(requestId, { resolve, timer });
      if (!this.send({ ...batch, requestId })) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve(err(appError('UNSUPPORTED', 'Person masks need the app window open')));
      }
    });
  }

  /** The renderer's answer (already validated by the IPC schema). */
  answer(requestId: string, result: Result<MaskBatchResult>): void {
    const waiting = this.pending.get(requestId);
    if (waiting === undefined) {
      return;
    }
    clearTimeout(waiting.timer);
    this.pending.delete(requestId);
    waiting.resolve(result);
  }

  /** Masks must match the frames: count and size. */
  static check(batch: MaskBatch, result: MaskBatchResult): Result<MaskBatchResult> {
    const size = batch.width * batch.height;
    if (
      result.masks.length !== batch.frames.length ||
      result.landmarks.length !== batch.frames.length ||
      result.masks.some((mask) => mask.length !== size)
    ) {
      return err(
        appError('INTERNAL', 'The mask worker returned the wrong number or size of masks'),
      );
    }
    return ok(result);
  }
}
