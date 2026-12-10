/**
 * Where a clip's picture goes in the sequence frame. One pure function, used by the preview now
 * and by export later, so both place pictures identically.
 */
import { IDENTITY_TRANSFORM } from '../model/timeline';
import type { Transform } from '../model/timeline';

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The picture fitted inside the frame (scale 1), keeping its shape. */
function fitted(picture: Size, frame: Size): Size {
  const scale = Math.min(frame.width / picture.width, frame.height / picture.height);
  return { width: picture.width * scale, height: picture.height * scale };
}

/** The picture's rectangle in frame coordinates (it may overhang the frame; that part is cropped). */
export function placement(picture: Size, frame: Size, transform: Transform | undefined): Rect {
  const t = transform ?? IDENTITY_TRANSFORM;
  const base = fitted(picture, frame);
  const width = base.width * t.scale;
  const height = base.height * t.scale;
  return {
    left: (frame.width - width) / 2 + t.x * frame.width,
    top: (frame.height - height) / 2 + t.y * frame.height,
    width,
    height,
  };
}

/** The scale at which the picture covers the whole frame (cropping the rest), centred. */
export function fillTransform(picture: Size, frame: Size): Transform {
  const base = fitted(picture, frame);
  const scale = Math.max(frame.width / base.width, frame.height / base.height);
  return { scale: Number(scale.toFixed(4)), x: 0, y: 0 };
}

/** True when the shapes differ enough that fitting leaves big bars (e.g. 16:9 into 9:16). */
export function shapesDiffer(picture: Size, frame: Size): boolean {
  const a = picture.width / picture.height;
  const b = frame.width / frame.height;
  return Math.max(a, b) / Math.min(a, b) > 1.2;
}
