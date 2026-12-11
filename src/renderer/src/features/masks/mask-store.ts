/**
 * Person masks for the preview: fetches a clip's mask file once, then decodes, refines and
 * caches frames as canvases — a few ahead during playback, so drawing never waits for one.
 */
import { readMaskIndex } from '../../../../shared/masks/mask-file';
import type { MaskFileIndex } from '../../../../shared/masks/mask-file';
import { GREY_FILL, maskFrameFor, refineMask } from '../../../../shared/masks/person';
import type { PersonParams } from '../../../../shared/masks/person';
import type { MediaItem } from '../../../../shared/model/media';
import { mediaUrl } from '../../../../shared/media-urls';

/** One frame's mask, ready to draw: `alpha` cuts the person out, `fill` colours them. */
export interface MaskImages {
  readonly alpha: HTMLCanvasElement;
  readonly fill: HTMLCanvasElement | null;
}

interface MaskFile {
  readonly index: MaskFileIndex;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

const KEEP_FRAMES = 90;
const LOOK_AHEAD = 8;

async function inflateRaw(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function canvasFrom(
  mask: Uint8Array,
  width: number,
  height: number,
  level: number,
  alpha: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const pixels = new ImageData(width, height);
  for (let i = 0; i < mask.length; i++) {
    pixels.data[i * 4] = level;
    pixels.data[i * 4 + 1] = level;
    pixels.data[i * 4 + 2] = level;
    pixels.data[i * 4 + 3] = Math.round((mask[i] ?? 0) * alpha);
  }
  canvas.getContext('2d')?.putImageData(pixels, 0, 0);
  return canvas;
}

export class MaskStore {
  private readonly files = new Map<string, MaskFile | 'loading' | 'failed'>();
  private readonly frames = new Map<string, MaskImages>();
  private readonly decoding = new Set<string>();
  /** The last frame drawn per clip, shown while the next one decodes. */
  private readonly latest = new Map<string, MaskImages>();

  constructor(private readonly onReady: () => void) {}

  /** Which mask frame a video at `seconds` shows, or null when it has no masks (yet). */
  frameAt(item: MediaItem, seconds: number): number | null {
    const file = this.file(item);
    if (file === null) {
      return null;
    }
    const { num, den } = file.index.rate;
    return Math.floor(seconds * (num / den) + 1e-3);
  }

  /**
   * The person mask for a clip at a source frame: ready images, the previous frame's while this
   * one decodes, or null (no masks, hidden by a fix, or nothing decoded yet).
   */
  get(
    clipId: string,
    item: MediaItem,
    sourceFrame: number,
    person: PersonParams,
  ): MaskImages | null {
    const file = this.file(item);
    if (file === null) {
      return null;
    }
    const frame = maskFrameFor(person, sourceFrame, file.index.frames);
    if (frame === null) {
      this.latest.delete(clipId);
      return null;
    }
    const found = this.frames.get(this.key(item, frame, person));
    for (let ahead = found === undefined ? 0 : 1; ahead <= LOOK_AHEAD; ahead++) {
      const next = maskFrameFor(person, sourceFrame + ahead, file.index.frames);
      if (next !== null) {
        this.decode(item, file, next, person);
      }
    }
    if (found !== undefined) {
      this.latest.set(clipId, found);
      return found;
    }
    return this.latest.get(clipId) ?? null;
  }

  private key(item: MediaItem, frame: number, person: PersonParams): string {
    const version = item.derived.mask?.version ?? '';
    return `${item.id}|${version}|${String(frame)}|${String(person.soften)}|${String(person.grow)}|${person.fill}`;
  }

  private file(item: MediaItem): MaskFile | null {
    const derived = item.derived.mask;
    if (derived?.status !== 'ready') {
      return null;
    }
    const id = `${item.id}|${derived.version}`;
    const file = this.files.get(id);
    if (file === undefined) {
      this.files.set(id, 'loading');
      void fetch(mediaUrl('mask', item.id, derived.version))
        .then((response) => response.arrayBuffer())
        .then((buffer) => {
          const bytes = new Uint8Array(buffer);
          const index = readMaskIndex(bytes);
          this.files.set(id, index === null ? 'failed' : { index, bytes });
          this.onReady();
        })
        .catch(() => {
          this.files.set(id, 'failed');
        });
      return null;
    }
    return typeof file === 'string' ? null : file;
  }

  private decode(item: MediaItem, file: MaskFile, frame: number, person: PersonParams): void {
    const key = this.key(item, frame, person);
    if (this.frames.has(key) || this.decoding.has(key)) {
      return;
    }
    const [offset, length] = file.index.offsets[frame] ?? [0, 0];
    if (length === 0) {
      return;
    }
    this.decoding.add(key);
    const { width, height } = file.index;
    void inflateRaw(file.bytes.slice(offset, offset + length))
      .then((raw) => {
        const mask = refineMask(raw, width, height, person);
        const fill =
          person.fill === 'none'
            ? null
            : person.fill === 'white'
              ? canvasFrom(mask, width, height, 255, 1)
              : canvasFrom(mask, width, height, GREY_FILL.level, GREY_FILL.alpha);
        this.frames.set(key, { alpha: canvasFrom(mask, width, height, 255, 1), fill });
        for (const old of [...this.frames.keys()].slice(
          0,
          Math.max(0, this.frames.size - KEEP_FRAMES),
        )) {
          this.frames.delete(old);
        }
        this.onReady();
      })
      .catch(() => undefined)
      .finally(() => {
        this.decoding.delete(key);
      });
  }
}
