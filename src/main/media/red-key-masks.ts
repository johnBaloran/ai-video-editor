/**
 * A stand-in for the mask worker, for automated tests only (the app uses it when started with
 * AVE_TEST_MASKS=red): "person" is every strongly red pixel, so generated footage with a red
 * shape has a known mask. Landmarks: the shape's centre as point 0.
 */
import { ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import type { MaskBatch, MaskBatchResult } from './mask-bridge';

export function redIsPerson(batch: MaskBatch): Promise<Result<MaskBatchResult>> {
  const masks = batch.frames.map((rgba) => {
    const mask = new Uint8Array(batch.width * batch.height);
    for (let i = 0; i < mask.length; i++) {
      const r = rgba[i * 4] ?? 0;
      const g = rgba[i * 4 + 1] ?? 0;
      const b = rgba[i * 4 + 2] ?? 0;
      mask[i] = r > 150 && g < 100 && b < 100 ? 255 : 0;
    }
    return mask;
  });
  const landmarks = masks.map((mask) => {
    let count = 0;
    let sx = 0;
    let sy = 0;
    mask.forEach((value, i) => {
      if (value > 0) {
        count++;
        sx += i % batch.width;
        sy += Math.floor(i / batch.width);
      }
    });
    if (count === 0) {
      return null;
    }
    const points = new Array<number>(99).fill(0);
    points[0] = sx / count / batch.width;
    points[1] = sy / count / batch.height;
    points[2] = 1;
    return points;
  });
  return Promise.resolve(ok({ masks, landmarks }));
}
