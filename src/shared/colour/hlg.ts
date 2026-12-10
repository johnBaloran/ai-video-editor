/**
 * HLG (BT.2100, as phones and the Osmo Pocket record "HLG") to SDR Rec.709, as a pure per-pixel
 * function compiled into a 3D LUT. FFmpeg applies that LUT when making proxies (and will on
 * export), so HLG footage looks the same everywhere instead of washed out.
 *
 * Input: HLG-encoded BT.2020 R'G'B' (0–1). Steps: HLG inverse OETF → scene light; BT.2100 OOTF
 * (system gamma 1.2) → display light; scale so HLG reference white lands at about 90% of the
 * SDR signal; BT.2020 → BT.709 primaries; a soft highlight roll-off instead of clipping; then
 * encode for an SDR display (gamma 2.4, as the rest of the pipeline).
 */
import type { Rgb } from './grade';

const A = 0.17883277;
const B = 1 - 4 * A;
const C = 0.5 - A * Math.log(4 * A);

/** HLG signal → relative scene light (0–1). */
export function hlgToScene(signal: number): number {
  const e = Math.min(1, Math.max(0, signal));
  return e <= 0.5 ? (e * e) / 3 : (Math.exp((e - C) / A) + B) / 12;
}

const SYSTEM_GAMMA = 1.2;
/** Display light of HLG reference white (75% signal): about 203 of 1000 nits. */
const REFERENCE_WHITE = Math.pow(hlgToScene(0.75), SYSTEM_GAMMA);
/** Reference white goes to this linear SDR level (≈ 91% signal after gamma 2.4). */
const SDR_WHITE = 0.8;
const KNEE = 0.8;

/** BT.2020 → BT.709 primaries (linear light). */
const TO_709: readonly (readonly [number, number, number])[] = [
  [1.6605, -0.5876, -0.0728],
  [-0.1246, 1.1329, -0.0083],
  [-0.0182, -0.1006, 1.1187],
];

/** Above the knee, highlights ease towards 1 instead of clipping. */
function rollOff(v: number): number {
  return v <= KNEE ? v : KNEE + (1 - KNEE) * (1 - Math.exp(-(v - KNEE) / (1 - KNEE)));
}

export function hlgToRec709([r, g, b]: Rgb): Rgb {
  const scene = [hlgToScene(r), hlgToScene(g), hlgToScene(b)] as const;
  // BT.2100 OOTF: the scene's luminance sets how much each channel is lifted.
  const luminance = 0.2627 * scene[0] + 0.678 * scene[1] + 0.0593 * scene[2];
  const lift = luminance <= 0 ? 0 : Math.pow(luminance, SYSTEM_GAMMA - 1);
  const display = scene.map((v) => ((v * lift) / REFERENCE_WHITE) * SDR_WHITE);
  const [dr = 0, dg = 0, db = 0] = display;
  const out = TO_709.map(([x, y, z]) => rollOff(Math.max(0, x * dr + y * dg + z * db)));
  const encode = (v: number): number => Math.pow(Math.min(1, Math.max(0, v)), 1 / 2.4);
  return [encode(out[0] ?? 0), encode(out[1] ?? 0), encode(out[2] ?? 0)];
}
