import { describe, expect, it } from 'vitest';

import { footageRate, footageSize, supportedRate } from '../../src/shared/footage-rate';
import type { MediaItem } from '../../src/shared/model/media';

let counter = 0;
function clip(
  rate: { num: number; den: number } | null,
  seconds: number,
  extra: Partial<MediaItem> = {},
): MediaItem {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`,
    path: '/footage/clip.mp4',
    fileName: 'clip.mp4',
    folder: '/footage',
    sizeBytes: 1000,
    kind: 'video',
    status: 'online',
    info: {
      container: 'mov',
      durationUs: seconds * 1_000_000,
      bitRate: null,
      video:
        rate === null
          ? null
          : {
              codec: 'hevc',
              profile: null,
              width: 3840,
              height: 2160,
              rotation: 0,
              frameRate: rate,
              variableFrameRate: false,
              pixelFormat: null,
              bitDepth: null,
              colorSpace: null,
              colorTransfer: null,
              colorPrimaries: null,
              colorRange: null,
              hdr: false,
            },
      audio: null,
    },
    recordedAt: null,
    importedAt: '2026-12-09T10:00:00.000Z',
    favourite: false,
    role: 'footage',
    language: 'auto',
    displayName: null,
    tags: [],
    proxyRecommended: false,
    tempo: null,
    derived: {},
    ...extra,
  };
}

describe('footage frame rate', () => {
  it('recognises 29.97 however the camera writes it', () => {
    expect(supportedRate(30000 / 1001)).toBe('29.97');
    expect(supportedRate(2997 / 100)).toBe('29.97');
    expect(supportedRate(30)).toBe('30');
    expect(supportedRate(120)).toBeNull();
  });

  it('is the rate most of the footage runs at, by length, ignoring references and stills', () => {
    const osmo = { num: 30000, den: 1001 };
    expect(footageRate([])).toBeNull();
    expect(
      footageRate([
        clip(osmo, 60),
        clip({ num: 60, den: 1 }, 10),
        clip({ num: 25, den: 1 }, 500, { role: 'reference' }),
        clip(null, 5, { kind: 'image' }),
      ]),
    ).toEqual({ label: '29.97', share: 60 / 70 });
    // Slow-motion clips at an unsupported rate count against the share, not for another rate.
    expect(footageRate([clip(osmo, 10), clip({ num: 120, den: 1 }, 30)])).toEqual({
      label: '29.97',
      share: 0.25,
    });
  });
});

describe('footage size', () => {
  const sized = (seconds: number, width: number, height: number, rotation: 0 | 90 = 0) => {
    const item = clip({ num: 30, den: 1 }, seconds);
    const video = item.info.video;
    return video === null
      ? item
      : { ...item, info: { ...item.info, video: { ...video, width, height, rotation } } };
  };

  it('is the shape most of the footage has, after rotation, ignoring references', () => {
    expect(footageSize([])).toBeNull();
    expect(
      footageSize([
        sized(60, 3840, 2160),
        sized(20, 1920, 1080, 90),
        { ...sized(500, 1080, 1920), role: 'reference' },
      ]),
    ).toEqual({ width: 3840, height: 2160 });
    expect(footageSize([sized(10, 3840, 2160), sized(30, 1920, 1080, 90)])).toEqual({
      width: 1080,
      height: 1920,
    });
  });
});
