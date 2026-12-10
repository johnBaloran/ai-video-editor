/**
 * Runs the beat tracker in a worker thread (rule 10: heavy work never blocks). The worker's
 * reply is validated, since anything crossing a thread boundary is untyped.
 */
import { Worker } from 'node:worker_threads';

import { BeatAnalysisSchema } from '../../shared/model/rhythm';
import type { BeatAnalysis } from './beats';
import workerPath from './beat-worker?modulePath';

export function analyseBeatsInWorker(samples: Float32Array): Promise<BeatAnalysis> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath);
    worker.once('message', (message: unknown) => {
      void worker.terminate();
      const parsed = BeatAnalysisSchema.safeParse(message);
      if (parsed.success) {
        resolve(parsed.data);
      } else {
        reject(new Error('The beat tracker returned an unexpected result'));
      }
    });
    worker.once('error', (error: unknown) => {
      void worker.terminate();
      reject(error instanceof Error ? error : new Error('The beat tracker failed'));
    });
    // Hand the samples over without copying when they own a plain ArrayBuffer.
    const { buffer } = samples;
    worker.postMessage(samples, buffer instanceof ArrayBuffer ? [buffer] : []);
  });
}
