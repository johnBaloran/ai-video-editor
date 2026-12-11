/**
 * Person masks and pose, off the UI thread: MediaPipe Pose Landmarker on the GPU (an
 * OffscreenCanvas). Everything it loads is bundled with the app — nothing is downloaded.
 */
import { PoseLandmarker } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url';

import modelUrl from '../../../../../resources/models/pose_landmarker_full.task?url';
import type { MaskRequest, MaskResponse } from './mask-protocol';

let landmarker: Promise<PoseLandmarker> | null = null;

function load(): Promise<PoseLandmarker> {
  landmarker ??= PoseLandmarker.createFromOptions(
    { wasmLoaderPath, wasmBinaryPath },
    {
      baseOptions: { modelAssetPath: modelUrl, delegate: 'GPU' },
      canvas: new OffscreenCanvas(1, 1),
      runningMode: 'VIDEO',
      numPoses: 1,
      outputSegmentationMasks: true,
    },
  );
  return landmarker;
}

/** Monotonic timestamps across batches, as VIDEO mode requires. */
let lastTimestamp = -1;

async function process(request: MaskRequest): Promise<Extract<MaskResponse, { type: 'result' }>> {
  const model = await load();
  const masks: Uint8Array<ArrayBuffer>[] = [];
  const landmarks: (number[] | null)[] = [];
  request.frames.forEach((pixels, index) => {
    const image = new ImageData(new Uint8ClampedArray(pixels), request.width, request.height);
    const timestamp = Math.max(lastTimestamp + 1, request.timestampsMs[index] ?? 0);
    lastTimestamp = timestamp;
    const result = model.detectForVideo(image, timestamp);
    const confidence = result.segmentationMasks?.[0]?.getAsFloat32Array();
    const mask = new Uint8Array(request.width * request.height);
    if (confidence !== undefined) {
      for (let i = 0; i < mask.length; i++) {
        mask[i] = Math.round(Math.min(1, Math.max(0, confidence[i] ?? 0)) * 255);
      }
    }
    masks.push(mask);
    const pose = result.landmarks[0];
    landmarks.push(
      pose === undefined ? null : pose.flatMap((point) => [point.x, point.y, point.visibility]),
    );
    result.close();
  });
  return { type: 'result', requestId: request.requestId, masks, landmarks };
}

addEventListener('message', (event: MessageEvent<MaskRequest>) => {
  const request = event.data;
  process(request).then(
    (response) => {
      postMessage(response, { transfer: response.masks.map((mask) => mask.buffer) });
    },
    (caught: unknown) => {
      const response: MaskResponse = {
        type: 'error',
        requestId: request.requestId,
        message: caught instanceof Error ? caught.message : 'Person masks failed',
      };
      postMessage(response);
    },
  );
});
