/**
 * The renderer side of person masks: answers main's `masks:process` requests by running the
 * MediaPipe worker (created on first use) and replying through `masks:result`.
 */
import type { MaskResponse } from './mask-protocol';

let worker: Worker | null = null;
const waiting = new Map<string, (response: MaskResponse) => void>();

function getWorker(): Worker {
  if (worker === null) {
    worker = new Worker(new URL('./mask-worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (event: MessageEvent<MaskResponse>) => {
      const resolve = waiting.get(event.data.requestId);
      waiting.delete(event.data.requestId);
      resolve?.(event.data);
    });
  }
  return worker;
}

/** Starts answering mask requests from main; returns a cleanup function. */
export function startMaskService(): () => void {
  return window.api.on('masks:process', (request) => {
    const answered = new Promise<MaskResponse>((resolve) => {
      waiting.set(request.requestId, resolve);
    });
    getWorker().postMessage(request, { transfer: request.frames.map((frame) => frame.buffer) });
    void answered.then((response) =>
      window.api.invoke(
        'masks:result',
        response.type === 'result'
          ? {
              requestId: response.requestId,
              masks: response.masks,
              landmarks: response.landmarks,
              error: null,
            }
          : { requestId: response.requestId, masks: [], landmarks: [], error: response.message },
      ),
    );
  });
}
