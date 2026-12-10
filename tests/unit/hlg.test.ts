import { describe, expect, it } from 'vitest';

import { escapeFilterValue, proxyArgs } from '../../src/main/media/derive';
import { isProxyRecommended } from '../../src/main/media/probe';
import { hlgToRec709, hlgToScene } from '../../src/shared/colour/hlg';

describe('HLG → Rec.709', () => {
  it('follows the BT.2100 HLG curve', () => {
    expect(hlgToScene(0)).toBe(0);
    expect(hlgToScene(0.5)).toBeCloseTo(1 / 12, 10);
    expect(hlgToScene(1)).toBeCloseTo(1, 6);
  });

  it('puts reference white near 91%, keeps black black, and greys in order', () => {
    expect(hlgToRec709([0, 0, 0])).toEqual([0, 0, 0]);
    expect(hlgToRec709([0.75, 0.75, 0.75])[0]).toBeCloseTo(0.911, 2);
    let previous = -1;
    for (let v = 0; v <= 1; v += 0.05) {
      const [out] = hlgToRec709([v, v, v]);
      expect(out).toBeGreaterThan(previous);
      previous = out;
    }
    // Peak white rolls off below full scale rather than clipping hard.
    expect(hlgToRec709([1, 1, 1])[0]).toBeLessThan(1);
    expect(hlgToRec709([1, 1, 1])[0]).toBeGreaterThan(0.97);
  });

  it('keeps saturated BT.2020 colours in range', () => {
    for (const rgb of [
      [0, 1, 0],
      [1, 0, 0],
      [0, 0, 1],
    ] as const) {
      for (const v of hlgToRec709(rgb)) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('HLG proxies', () => {
  it('are recommended for HDR footage', () => {
    expect(
      isProxyRecommended({
        codec: 'hevc',
        profile: 'Main 10',
        width: 3840,
        height: 2160,
        rotation: 0,
        frameRate: { num: 30, den: 1 },
        variableFrameRate: false,
        pixelFormat: 'yuv420p10le',
        bitDepth: 10,
        colorSpace: 'bt2020nc',
        colorTransfer: 'arib-std-b67',
        colorPrimaries: 'bt2020',
        colorRange: 'tv',
        hdr: true,
      }),
    ).toBe(true);
  });

  it('escape the LUT path for the filter graph and tag the result as Rec.709', () => {
    expect(escapeFilterValue("/Users/me/It's a, test/x.cube")).toBe(
      "/Users/me/It\\\\\\'s a\\, test/x.cube",
    );
    expect(escapeFilterValue('/a:b')).toBe('/a\\\\:b');
    const args = proxyArgs('/in.mov', '/out.mp4', 720, { num: 30, den: 1 }, false, '/p/hlg.cube');
    const filters = args[args.indexOf('-vf') + 1] ?? '';
    expect(filters).toContain('in_color_matrix=bt2020');
    expect(filters).toContain('format=gbrpf32le,lut3d=file=/p/hlg.cube');
    expect(args).toEqual(expect.arrayContaining(['-color_trc', 'bt709']));
    // Non-HLG proxies are unchanged.
    const plain = proxyArgs('/in.mov', '/out.mp4', 720, { num: 30, den: 1 }, false);
    expect(plain[plain.indexOf('-vf') + 1]).toBe('scale=-2:720');
  });
});
