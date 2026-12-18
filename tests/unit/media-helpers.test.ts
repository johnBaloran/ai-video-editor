import { describe, expect, it } from 'vitest';

import { parseProgressLine } from '../../src/main/ffmpeg/run';
import {
  automaticKinds,
  filmstripArgs,
  proxyArgs,
  thumbnailArgs,
  WaveformBuilder,
  waveformArgs,
} from '../../src/main/media/derive';
import { parseRange } from '../../src/main/media/range';
import { isSupportedExtension } from '../../src/main/media/scan';
import { mediaUrl, parseMediaUrl } from '../../src/shared/media-urls';
import type { MediaInfo } from '../../src/shared/model/media';

const ID = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';

describe('parseRange', () => {
  it('handles open, closed and suffix ranges', () => {
    expect(parseRange('bytes=0-', 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange('bytes=100-199', 1000)).toEqual({ start: 100, end: 199 });
    expect(parseRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
  });

  it('returns null without a usable header and invalid when unsatisfiable', () => {
    expect(parseRange(null, 1000)).toBeNull();
    expect(parseRange('items=0-1', 1000)).toBeNull();
    expect(parseRange('bytes=1000-', 1000)).toBe('invalid');
    expect(parseRange('bytes=500-100', 1000)).toBe('invalid');
    expect(parseRange('bytes=-', 1000)).toBe('invalid');
  });
});

describe('media URLs', () => {
  it('round-trips asset and id, with a version for cache-busting', () => {
    const url = mediaUrl('thumbnail', ID, '2026-12-09T12:00:00.000Z');
    expect(url).toBe(`ave-media://thumbnail/${ID}?v=2026-12-09T12%3A00%3A00.000Z`);
    expect(parseMediaUrl(url)).toEqual({ asset: 'thumbnail', mediaId: ID });
  });

  it('rejects other schemes, unknown assets and path-like ids', () => {
    expect(parseMediaUrl(`file:///${ID}`)).toBeNull();
    expect(parseMediaUrl(`ave-media://secrets/${ID}`)).toBeNull();
    expect(parseMediaUrl('ave-media://source/..%2F..%2Fetc%2Fpasswd')).toBeNull();
    expect(parseMediaUrl('not a url')).toBeNull();
  });
});

describe('FFmpeg recipes', () => {
  const source = '/Volumes/Card/DJI_0001.MP4';
  const recipes = [
    thumbnailArgs(source, '/p/cache/thumbnails/x.partial.jpg', 10_000_000),
    filmstripArgs(source, '/p/cache/filmstrips/x.partial.jpg', 10_000_000),
    proxyArgs(source, '/p/cache/proxies/x.partial.mp4', 720, { num: 30000, den: 1001 }, true),
    waveformArgs(source),
  ];

  it('only ever reads the source file (it only appears right after -i)', () => {
    for (const args of recipes) {
      const positions = args.flatMap((arg, index) => (arg === source ? [index] : []));
      expect(positions.length).toBeGreaterThan(0);
      for (const position of positions) {
        expect(args[position - 1]).toBe('-i');
      }
      expect(args.at(-1)).not.toBe(source);
    }
  });

  it('seeks the poster frame ~10% in, capped at 1 s', () => {
    expect(thumbnailArgs(source, 'o.jpg', 5_000_000).slice(0, 2)).toEqual(['-ss', '0.500']);
    expect(thumbnailArgs(source, 'o.jpg', 600_000_000).slice(0, 2)).toEqual(['-ss', '1.000']);
  });

  it('seeks to the middle of ten equal slices for filmstrips', () => {
    const args = filmstripArgs(source, 'o.jpg', 10_000_000);
    const seeks = args.flatMap((arg, index) => (arg === '-ss' ? [args[index + 1]] : []));
    expect(seeks).toEqual([
      '0.500',
      '1.500',
      '2.500',
      '3.500',
      '4.500',
      '5.500',
      '6.500',
      '7.500',
      '8.500',
      '9.500',
    ]);
    expect(args.join(' ')).toContain('hstack=inputs=10');
  });

  it('conforms VFR proxies to a constant rate with the hardware encoder', () => {
    const args = proxyArgs(source, 'o.mp4', 540, { num: 30000, den: 1001 }, true);
    expect(args.join(' ')).toContain('-fps_mode cfr -r 30000/1001');
    expect(args).toContain('h264_videotoolbox');
    expect(args.join(' ')).toContain('scale=-2:540');
    expect(proxyArgs(source, 'o.mp4', 540, { num: 25, den: 1 }, false)).not.toContain('-fps_mode');
  });

  it('picks automatic derived assets by stream type', () => {
    const info = (video: boolean, audio: boolean): MediaInfo => ({
      container: 'mov',
      durationUs: 1,
      bitRate: null,
      video: video
        ? {
            codec: 'h264',
            profile: null,
            width: 1,
            height: 1,
            rotation: 0,
            frameRate: { num: 25, den: 1 },
            variableFrameRate: false,
            pixelFormat: 'yuv420p',
            bitDepth: 8,
            colorSpace: null,
            colorTransfer: null,
            colorPrimaries: null,
            colorRange: null,
            hdr: false,
          }
        : null,
      audio: audio ? { codec: 'aac', sampleRate: 48000, channels: 2, channelLayout: null } : null,
    });
    expect(automaticKinds(info(true, true), false)).toEqual(['thumbnail', 'filmstrip', 'waveform']);
    expect(automaticKinds(info(true, false), true)).toEqual(['thumbnail', 'filmstrip', 'proxy']);
    // A still: only a thumbnail (nothing moves, nothing to proxy).
    expect(automaticKinds({ ...info(true, false), durationUs: 0 }, true)).toEqual(['thumbnail']);
    expect(automaticKinds(info(false, true), true)).toEqual(['waveform']);
    // "Analyse shots on import": footage only — not references, stills or sound.
    expect(automaticKinds(info(true, true), false, 'footage', true)).toContain('shots');
    expect(automaticKinds(info(true, true), false, 'reference', true)).not.toContain('shots');
    expect(automaticKinds({ ...info(true, false), durationUs: 0 }, false, 'footage', true)).toEqual(
      ['thumbnail'],
    );
    expect(automaticKinds(info(false, true), false, 'footage', true)).toEqual(['waveform']);
  });
});

describe('WaveformBuilder', () => {
  it('makes one peak per 80 samples and survives odd chunk boundaries', () => {
    const samples = new Int16Array(160);
    samples[10] = 16_384; // half scale in bucket 0
    samples[100] = -32_768; // full scale in bucket 1
    const bytes = Buffer.from(samples.buffer);

    const builder = new WaveformBuilder();
    builder.push(bytes.subarray(0, 21)); // split mid-sample
    builder.push(bytes.subarray(21, 201));
    builder.push(bytes.subarray(201));
    expect([...builder.finish()]).toEqual([128, 255]);
  });

  it('flushes a partial final bucket', () => {
    const builder = new WaveformBuilder();
    builder.push(Buffer.from(new Int16Array([0, 32_767]).buffer));
    expect(builder.finish()).toHaveLength(1);
  });
});

describe('misc', () => {
  it('parses FFmpeg progress lines', () => {
    expect(parseProgressLine('out_time_us=1500000')).toBe(1_500_000);
    expect(parseProgressLine('frame=12')).toBeNull();
  });

  it('recognises supported extensions case-insensitively', () => {
    expect(isSupportedExtension('/a/DJI_0001.MP4')).toBe(true);
    expect(isSupportedExtension('/a/song.FLAC')).toBe(true);
    expect(isSupportedExtension('/a/notes.txt')).toBe(false);
    expect(isSupportedExtension('/a/photo.JPG')).toBe(true);
    expect(isSupportedExtension('/a/sticker.png')).toBe(true);
    expect(isSupportedExtension('/a/photo.heic')).toBe(false); // Chromium can't draw HEIC
  });
});
