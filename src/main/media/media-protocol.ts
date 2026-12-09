/**
 * The `ave-media:` scheme (src/shared/media-urls.ts). Serves source media, proxies and cached
 * assets of the open project by media id only — the renderer can never name an arbitrary path.
 * Supports HTTP Range requests so <video> can seek.
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';

import { protocol } from 'electron';

import { MEDIA_SCHEME, parseMediaUrl } from '../../shared/media-urls';
import type { ParsedMediaUrl } from '../../shared/media-urls';
import type { ResolvedAsset } from './media-service';
import { parseRange } from './range';

/** Must run before `app.whenReady()`. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        stream: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

const CORS = { 'Access-Control-Allow-Origin': '*' };

async function serveFile(asset: ResolvedAsset, request: Request): Promise<Response> {
  let size: number;
  try {
    size = (await stat(asset.path)).size;
  } catch {
    return new Response('Not found', { status: 404, headers: CORS });
  }
  const range = parseRange(request.headers.get('Range'), size);
  if (range === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: { ...CORS, 'Content-Range': `bytes */${String(size)}` },
    });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  const body = Readable.toWeb(createReadStream(asset.path, { start, end }));
  const headers: Record<string, string> = {
    ...CORS,
    'Content-Type': asset.contentType,
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  };
  if (range === null) {
    return new Response(body, { status: 200, headers });
  }
  headers['Content-Range'] = `bytes ${String(start)}-${String(end)}/${String(size)}`;
  return new Response(body, { status: 206, headers });
}

/** Must run after `app.whenReady()`. */
export function handleMediaScheme(
  resolve: (request: ParsedMediaUrl) => ResolvedAsset | null,
): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const parsed = parseMediaUrl(request.url);
    const asset = parsed === null ? null : resolve(parsed);
    if (asset === null) {
      return new Response('Not found', { status: 404, headers: CORS });
    }
    return serveFile(asset, request);
  });
}
