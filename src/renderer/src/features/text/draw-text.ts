/**
 * Draws a text item into a canvas laid out in sequence pixels (W×H). The same function draws
 * the live preview and the frames export lays over the video, so the two always match.
 */
import type { TextItem } from '../../../../shared/model/timeline';
import { cornersAt, textState } from '../../../../shared/text/animation';
import type { Corners } from '../../../../shared/text/animation';

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface Layout {
  readonly font: string;
  readonly px: number;
  readonly lines: readonly string[];
  readonly lineHeight: number;
  readonly width: number;
  readonly height: number;
  readonly padding: number;
}

function layout(ctx: Context, item: TextItem, W: number, H: number): Layout {
  const { style } = item;
  const px = style.size * H;
  const font = `${style.italic ? 'italic ' : ''}${String(style.weight)} ${px.toFixed(1)}px "${style.font}", system-ui, sans-serif`;
  ctx.font = font;
  const words = style.uppercase ? item.content.toUpperCase() : item.content;
  const limit = style.maxWidth * W;
  const lines: string[] = [];
  for (const paragraph of words.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const attempt = line === '' ? word : `${line} ${word}`;
      if (line !== '' && ctx.measureText(attempt).width > limit) {
        lines.push(line);
        line = word;
      } else {
        line = attempt;
      }
    }
    lines.push(line);
  }
  const lineHeight = px * 1.2;
  const width = Math.max(...lines.map((line) => ctx.measureText(line).width), 1);
  const padding = style.boxOpacity > 0 ? px * 0.3 : px * 0.15 + style.outline * px;
  return { font, px, lines, lineHeight, width, height: lineHeight * lines.length, padding };
}

/** The text block drawn flat with its top-left at (0, 0) of `ctx`, `letters` letters shown. */
function drawBlock(ctx: Context, item: TextItem, L: Layout, letters: number): void {
  const { style } = item;
  const blockWidth = L.width + L.padding * 2;
  const blockHeight = L.height + L.padding * 2;
  if (style.boxOpacity > 0) {
    ctx.globalAlpha *= style.boxOpacity;
    ctx.fillStyle = style.box;
    const r = L.px * 0.2;
    ctx.beginPath();
    ctx.roundRect(0, 0, blockWidth, blockHeight, r);
    ctx.fill();
    ctx.globalAlpha /= style.boxOpacity;
  }
  ctx.font = L.font;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  let remaining = letters;
  L.lines.forEach((line, index) => {
    const shown = remaining >= line.length ? line : line.slice(0, Math.max(0, remaining));
    remaining -= line.length + 1;
    if (shown === '') {
      return;
    }
    const lineWidth = ctx.measureText(line).width;
    const x =
      L.padding +
      (style.align === 'left'
        ? 0
        : style.align === 'right'
          ? L.width - lineWidth
          : (L.width - lineWidth) / 2);
    const y = L.padding + L.lineHeight * (index + 0.5);
    if (style.outline > 0) {
      ctx.strokeStyle = style.outlineColour;
      ctx.lineWidth = style.outline * L.px * 2;
      ctx.strokeText(shown, x, y);
    }
    if (style.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.6)';
      ctx.shadowBlur = L.px * 0.12;
      ctx.shadowOffsetY = L.px * 0.04;
    }
    ctx.fillStyle = style.colour;
    ctx.fillText(shown, x, y);
    ctx.shadowColor = 'transparent';
  });
}

/** Draws `item` at `frame` frames into it, in a W×H sequence-pixel space. */
export function drawText(ctx: Context, item: TextItem, frame: number, W: number, H: number): void {
  const state = textState(item, frame);
  if (state.alpha <= 0) {
    return;
  }
  const L = layout(ctx, item, W, H);
  const blockWidth = L.width + L.padding * 2;
  const blockHeight = L.height + L.padding * 2;
  const corners = cornersAt(item, frame);
  ctx.save();
  ctx.globalAlpha *= state.alpha;
  if (corners === null) {
    const cx = item.style.x * W;
    const cy = (item.style.y + state.dy) * H;
    ctx.translate(cx, cy);
    ctx.scale(state.scale, state.scale);
    ctx.translate(-blockWidth / 2, -blockHeight / 2);
    drawBlock(ctx, item, L, state.letters);
  } else {
    const flat = new OffscreenCanvas(Math.ceil(blockWidth), Math.ceil(blockHeight));
    const flatCtx = flat.getContext('2d');
    if (flatCtx !== null) {
      drawBlock(flatCtx, item, L, state.letters);
      warp(ctx, flat, corners, W, H);
    }
  }
  ctx.restore();
}

/**
 * Maps the flat block onto four pinned corners (TL, TR, BR, BL, fractions of the frame): split
 * into a grid of triangles, each drawn with the affine transform that fits it (a close
 * approximation of a perspective warp).
 */
function warp(ctx: Context, source: OffscreenCanvas, corners: Corners, W: number, H: number): void {
  const [tl, tr, br, bl] = corners;
  const at = (u: number, v: number): { x: number; y: number } => ({
    x: (tl.x * (1 - u) * (1 - v) + tr.x * u * (1 - v) + br.x * u * v + bl.x * (1 - u) * v) * W,
    y: (tl.y * (1 - u) * (1 - v) + tr.y * u * (1 - v) + br.y * u * v + bl.y * (1 - u) * v) * H,
  });
  const steps = 8;
  const sw = source.width;
  const sh = source.height;
  for (let j = 0; j < steps; j++) {
    for (let i = 0; i < steps; i++) {
      const u0 = i / steps;
      const u1 = (i + 1) / steps;
      const v0 = j / steps;
      const v1 = (j + 1) / steps;
      const triangles: [number, number][][] = [
        [
          [u0, v0],
          [u1, v0],
          [u0, v1],
        ],
        [
          [u1, v0],
          [u1, v1],
          [u0, v1],
        ],
      ];
      for (const triangle of triangles) {
        const [a, b, c] = triangle.map(([u, v]) => ({ s: { x: u * sw, y: v * sh }, d: at(u, v) }));
        if (a === undefined || b === undefined || c === undefined) {
          continue;
        }
        drawTriangle(ctx, source, a, b, c);
      }
    }
  }
}

interface Vertex {
  readonly s: { x: number; y: number };
  readonly d: { x: number; y: number };
}

function drawTriangle(ctx: Context, image: OffscreenCanvas, a: Vertex, b: Vertex, c: Vertex): void {
  // Solve the affine transform taking the source triangle onto the destination one.
  const denominator = (b.s.x - a.s.x) * (c.s.y - a.s.y) - (c.s.x - a.s.x) * (b.s.y - a.s.y);
  if (Math.abs(denominator) < 1e-9) {
    return;
  }
  const m11 = ((b.d.x - a.d.x) * (c.s.y - a.s.y) - (c.d.x - a.d.x) * (b.s.y - a.s.y)) / denominator;
  const m12 = ((b.d.y - a.d.y) * (c.s.y - a.s.y) - (c.d.y - a.d.y) * (b.s.y - a.s.y)) / denominator;
  const m21 = ((c.d.x - a.d.x) * (b.s.x - a.s.x) - (b.d.x - a.d.x) * (c.s.x - a.s.x)) / denominator;
  const m22 = ((c.d.y - a.d.y) * (b.s.x - a.s.x) - (b.d.y - a.d.y) * (c.s.x - a.s.x)) / denominator;
  const dx = a.d.x - m11 * a.s.x - m21 * a.s.y;
  const dy = a.d.y - m12 * a.s.x - m22 * a.s.y;
  ctx.save();
  // Clip to the destination triangle, nudged outwards half a pixel to hide seams.
  const cx = (a.d.x + b.d.x + c.d.x) / 3;
  const cy = (a.d.y + b.d.y + c.d.y) / 3;
  const grow = (p: { x: number; y: number }): [number, number] => {
    const distance = Math.hypot(p.x - cx, p.y - cy);
    const len = distance > 0 ? distance : 1;
    return [p.x + ((p.x - cx) / len) * 0.5, p.y + ((p.y - cy) / len) * 0.5];
  };
  ctx.beginPath();
  ctx.moveTo(...grow(a.d));
  ctx.lineTo(...grow(b.d));
  ctx.lineTo(...grow(c.d));
  ctx.closePath();
  ctx.clip();
  ctx.transform(m11, m12, m21, m22, dx, dy);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
}

/** A text item's frames as PNGs at sequence size (for export): only the frames that change. */
export async function renderTextFrames(
  item: TextItem,
  frames: readonly number[],
  W: number,
  H: number,
): Promise<Uint8Array<ArrayBuffer>[]> {
  const pngs: Uint8Array<ArrayBuffer>[] = [];
  for (const frame of frames) {
    const canvas = new OffscreenCanvas(W, H);
    const ctx = canvas.getContext('2d');
    if (ctx !== null) {
      drawText(ctx, item, frame, W, H);
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    pngs.push(new Uint8Array(await blob.arrayBuffer()));
  }
  return pngs;
}
