/** Worker thread: measures batches of 160×90 greyscale frames (see frame-meter.ts). */
import { parentPort } from 'node:worker_threads';

import { frameStats } from '../../shared/analysis/frame-stats';

let previous: Uint8Array | null = null;

parentPort?.on('message', (message: unknown) => {
  const frames = Array.isArray(message) ? message.filter((f) => f instanceof Uint8Array) : [];
  const stats = frames.map((frame) => {
    const measured = frameStats(frame, previous);
    previous = frame;
    return measured;
  });
  parentPort?.postMessage(stats);
});
