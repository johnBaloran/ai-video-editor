/** Messages between the renderer's mask service and its worker. */
export interface MaskRequest {
  readonly requestId: string;
  readonly width: number;
  readonly height: number;
  /** RGBA frames, width × height × 4 bytes each. */
  readonly frames: readonly Uint8Array[];
  readonly timestampsMs: readonly number[];
}

export type MaskResponse =
  | {
      readonly type: 'result';
      readonly requestId: string;
      /** One 8-bit mask per frame (0 = background, 255 = person). */
      readonly masks: readonly Uint8Array<ArrayBuffer>[];
      /** Per frame: 33 × (x, y, visibility), or null when nobody was found. */
      readonly landmarks: readonly (number[] | null)[];
    }
  | { readonly type: 'error'; readonly requestId: string; readonly message: string };
