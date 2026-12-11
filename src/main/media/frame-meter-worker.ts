/** The frame meter on a worker thread (the app's; tests use directFrameMeter). */
import { Worker } from 'node:worker_threads';

import { z } from 'zod';

import type { FrameStats } from '../../shared/analysis/frame-stats';
import type { FrameMeter } from './frame-meter';
import workerPath from './frame-worker?modulePath';

const StatsSchema = z.array(
  z.object({
    brightness: z.number(),
    sharpness: z.number(),
    dx: z.number(),
    dy: z.number(),
    change: z.number(),
  }),
);

export function workerFrameMeter(): FrameMeter {
  const worker = new Worker(workerPath);
  let queue: Promise<unknown> = Promise.resolve();
  return {
    measure: (frames) => {
      const next = queue.then(
        () =>
          new Promise<FrameStats[]>((resolve, reject) => {
            const fail = (error: unknown): void => {
              reject(error instanceof Error ? error : new Error('Footage analysis failed'));
            };
            worker.once('error', fail);
            worker.once('message', (message: unknown) => {
              worker.off('error', fail);
              const parsed = StatsSchema.safeParse(message);
              if (parsed.success) {
                resolve(parsed.data);
              } else {
                reject(new Error('Footage analysis returned an unexpected result'));
              }
            });
            worker.postMessage(
              frames,
              frames.flatMap((frame) =>
                frame.buffer instanceof ArrayBuffer ? [frame.buffer] : [],
              ),
            );
          }),
      );
      queue = next.catch(() => undefined);
      return next;
    },
    close: () => {
      void worker.terminate();
    },
  };
}
