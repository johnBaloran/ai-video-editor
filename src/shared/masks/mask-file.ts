/**
 * A clip's person-mask file: each frame's 8-bit mask (raw-deflated), then a JSON index, then a
 * 12-byte footer (index length, little-endian u32, and the magic "AVEMASK1").
 */
import { z } from 'zod';

import { RationalSchema } from '../time';

export const MASK_MAGIC = 'AVEMASK1';

export const MaskFileIndexSchema = z
  .object({
    version: z.literal(1),
    width: z.number().int().positive().max(4096),
    height: z.number().int().positive().max(4096),
    /** Source frame rate: mask n belongs to source frame n. */
    rate: RationalSchema,
    frames: z.number().int().positive(),
    /** Byte offset and length of each frame's deflated mask. */
    offsets: z.array(z.tuple([z.number().int().min(0), z.number().int().positive()])).readonly(),
    /** Per frame: 33 × (x, y, visibility) body landmarks (0–1), or null when nobody was found. */
    landmarks: z.array(z.array(z.number()).length(99).readonly().nullable()).readonly(),
  })
  .readonly()
  .refine(
    (index) => index.offsets.length === index.frames && index.landmarks.length === index.frames,
    'One entry per frame',
  );
export type MaskFileIndex = z.infer<typeof MaskFileIndexSchema>;

/** Reads the index from a whole mask file's bytes; null if it isn't one. */
export function readMaskIndex(bytes: Uint8Array): MaskFileIndex | null {
  if (bytes.length < 12) {
    return null;
  }
  const footer = bytes.subarray(bytes.length - 12);
  const magic = new TextDecoder().decode(footer.subarray(4));
  if (magic !== MASK_MAGIC) {
    return null;
  }
  const length = new DataView(footer.buffer, footer.byteOffset, 12).getUint32(0, true);
  const start = bytes.length - 12 - length;
  if (start < 0) {
    return null;
  }
  try {
    const parsed = MaskFileIndexSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + length))),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
