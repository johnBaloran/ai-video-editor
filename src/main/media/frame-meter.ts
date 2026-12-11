/**
 * Measures footage frames off the main thread: a worker keeps the previous frame between batches,
 * so movement is measured across batch boundaries too. Tests use the same maths directly.
 */
import { frameStats } from '../../shared/analysis/frame-stats';
import type { FrameStats } from '../../shared/analysis/frame-stats';

export interface FrameMeter {
  /** Stats for each frame (160×90 greyscale), in order, continuing from the last batch. */
  readonly measure: (frames: readonly Uint8Array[]) => Promise<FrameStats[]>;
  readonly close: () => void;
}

/** The same measurements on this thread (tests, and tiny clips). */
export function directFrameMeter(): FrameMeter {
  let previous: Uint8Array | null = null;
  return {
    measure: (frames) =>
      Promise.resolve(
        frames.map((frame) => {
          const stats = frameStats(frame, previous);
          previous = frame;
          return stats;
        }),
      ),
    close: () => undefined,
  };
}
