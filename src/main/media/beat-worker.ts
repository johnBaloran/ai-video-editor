/** Worker thread: runs the beat tracker off the main thread. */
import { parentPort } from 'node:worker_threads';

import { analyseBeats } from './beats';

parentPort?.on('message', (message: unknown) => {
  const samples = message instanceof Float32Array ? message : new Float32Array(0);
  parentPort?.postMessage(analyseBeats(samples));
});
