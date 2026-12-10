import { describe, expect, it } from 'vitest';

import {
  isProxyRecommended,
  normaliseProbe,
  parseDecimalMicros,
  parseRational,
} from '../../src/main/media/probe';

// Shapes copied from real FFprobe 9.1 output (trimmed to the fields that matter).
const h264WithAudio = {
  streams: [
    {
      index: 0,
      codec_type: 'video',
      codec_name: 'h264',
      profile: 'High',
      width: 1920,
      height: 1080,
      pix_fmt: 'yuv420p',
      r_frame_rate: '30000/1001',
      avg_frame_rate: '30000/1001',
      bits_per_raw_sample: '8',
      duration: '2.002000',
      disposition: { attached_pic: 0 },
      tags: { creation_time: '2026-06-01T18:30:00.000000Z' },
    },
    {
      index: 1,
      codec_type: 'audio',
      codec_name: 'aac',
      sample_rate: '48000',
      channels: 1,
      channel_layout: 'mono',
    },
  ],
  format: {
    format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
    duration: '2.002000',
    bit_rate: '6273150',
    tags: { creation_time: '2026-06-01T18:30:00.000000Z' },
  },
};

function withVideo(overrides: Record<string, unknown>): unknown {
  const [video, audio] = h264WithAudio.streams;
  return { ...h264WithAudio, streams: [{ ...video, ...overrides }, audio] };
}

describe('parse helpers', () => {
  it('parses decimal seconds into exact microseconds', () => {
    expect(parseDecimalMicros('2.002000')).toBe(2_002_000);
    expect(parseDecimalMicros('3603.6036')).toBe(3_603_603_600);
    expect(parseDecimalMicros('1')).toBe(1_000_000);
    expect(parseDecimalMicros('0.0000009')).toBe(0); // beyond µs precision truncates
    expect(parseDecimalMicros('N/A')).toBeNull();
    expect(parseDecimalMicros('-1.0')).toBeNull();
    expect(parseDecimalMicros(undefined)).toBeNull();
  });

  it('parses rationals and rejects 0/0', () => {
    expect(parseRational('30000/1001')).toEqual({ num: 30000, den: 1001 });
    expect(parseRational('50/2')).toEqual({ num: 25, den: 1 });
    expect(parseRational('0/0')).toBeNull();
    expect(parseRational('29.97')).toBeNull();
  });
});

describe('normaliseProbe', () => {
  it('normalises an H.264 clip with audio', () => {
    const result = normaliseProbe(h264WithAudio);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe('video');
    expect(result.value.recordedAt).toBe('2026-06-01T18:30:00.000Z');
    expect(result.value.proxyRecommended).toBe(false);
    expect(result.value.info).toMatchObject({
      durationUs: 2_002_000,
      bitRate: 6_273_150,
      video: {
        codec: 'h264',
        width: 1920,
        height: 1080,
        rotation: 0,
        frameRate: { num: 30000, den: 1001 },
        variableFrameRate: false,
        bitDepth: 8,
        hdr: false,
      },
      audio: { codec: 'aac', sampleRate: 48000, channels: 1, channelLayout: 'mono' },
    });
  });

  it('reads display rotation from the display matrix (phone/vertical clips)', () => {
    const result = normaliseProbe(withVideo({ side_data_list: [{ rotation: -90 }] }));
    expect(result.ok && result.value.info.video?.rotation).toBe(270);
  });

  it('detects 10-bit HDR (HLG) from pixel format and transfer', () => {
    const result = normaliseProbe(
      withVideo({
        codec_name: 'hevc',
        pix_fmt: 'yuv420p10le',
        bits_per_raw_sample: undefined,
        color_transfer: 'arib-std-b67',
        color_primaries: 'bt2020',
      }),
    );
    expect(result.ok && result.value.info.video).toMatchObject({ bitDepth: 10, hdr: true });
  });

  it('flags variable frame rate and snaps to the nearest standard rate', () => {
    const result = normaliseProbe(
      withVideo({ r_frame_rate: '60/1', avg_frame_rate: '1798201/60000' }),
    );
    expect(result.ok && result.value.info.video).toMatchObject({
      variableFrameRate: true,
      frameRate: { num: 30000, den: 1001 },
    });
    expect(result.ok && result.value.proxyRecommended).toBe(true);
  });

  it('treats audio with cover art as audio', () => {
    const result = normaliseProbe({
      streams: [
        { index: 0, codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', channels: 2 },
        {
          index: 1,
          codec_type: 'video',
          codec_name: 'mjpeg',
          width: 600,
          height: 600,
          r_frame_rate: '90000/1',
          disposition: { attached_pic: 1 },
        },
      ],
      format: { format_name: 'mp3', duration: '180.5' },
    });
    expect(result.ok && result.value.kind).toBe('audio');
    expect(result.ok && result.value.info.video).toBeNull();
  });

  it('ignores 1904/1970 placeholder creation times', () => {
    const result = normaliseProbe({
      ...h264WithAudio,
      format: { ...h264WithAudio.format, tags: { creation_time: '1904-01-01T00:00:00Z' } },
      streams: h264WithAudio.streams.map((stream) => ({ ...stream, tags: {} })),
    });
    expect(result.ok && result.value.recordedAt).toBeNull();
  });

  it('rejects files without playable streams or duration', () => {
    expect(normaliseProbe({ streams: [], format: { duration: '1.0' } }).ok).toBe(false);
    // A damaged video: a video stream in a video container, but no duration.
    const damaged = normaliseProbe({
      streams: [
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'h264',
          width: 1,
          height: 1,
          r_frame_rate: '25/1',
        },
      ],
      format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    });
    expect(damaged.ok).toBe(false);
    expect(normaliseProbe('not json').ok).toBe(false);
  });
});

describe('isProxyRecommended', () => {
  const base = normaliseProbe(h264WithAudio);
  const video = base.ok ? base.value.info.video : null;

  it('is false for 8-bit 4:2:0 H.264', () => {
    expect(isProxyRecommended(video)).toBe(false);
  });

  it('is true for ProRes and 4:2:2', () => {
    if (video === null) throw new Error('fixture');
    expect(isProxyRecommended({ ...video, codec: 'prores' })).toBe(true);
    expect(isProxyRecommended({ ...video, pixelFormat: 'yuv422p10le' })).toBe(true);
  });
});

describe('still images', () => {
  // Real FFprobe 9.1 output for a generated PNG and JPEG (trimmed).
  const png = {
    streams: [
      {
        index: 0,
        codec_type: 'video',
        codec_name: 'png',
        width: 320,
        height: 240,
        pix_fmt: 'rgba',
        r_frame_rate: '25/1',
        avg_frame_rate: '25/1',
        disposition: { attached_pic: 0 },
      },
    ],
    format: { format_name: 'png_pipe' },
  };
  const jpeg = {
    streams: [
      { ...png.streams[0], codec_name: 'mjpeg', pix_fmt: 'yuvj420p', duration: '0.040000' },
    ],
    format: { format_name: 'image2', duration: '0.040000' },
  };

  it('are images with no duration, whatever the image demuxer reports', () => {
    for (const raw of [png, jpeg]) {
      const result = normaliseProbe(raw);
      expect(result.ok && result.value.kind).toBe('image');
      expect(result.ok && result.value.info.durationUs).toBe(0);
      expect(result.ok && result.value.proxyRecommended).toBe(false);
    }
  });
});
