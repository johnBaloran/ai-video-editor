/**
 * The preview's sound mix in Web Audio: each sound player runs through its own gain and
 * three-band EQ into a master bus with a meter. Gains glide (no clicks); levels are read back
 * for ducking and for the master meter's clip warning.
 */
import { gainToDb } from '../../../../shared/timeline/audio-mix';

export interface Eq {
  readonly low: number;
  readonly mid: number;
  readonly high: number;
}

interface Chain {
  readonly gain: GainNode;
  readonly low: BiquadFilterNode;
  readonly mid: BiquadFilterNode;
  readonly high: BiquadFilterNode;
  readonly analyser: AnalyserNode;
}

/** At or above this peak (dBFS) the master is clipping. */
export const CLIP_DB = -0.1;
const GLIDE_SECONDS = 0.012;

export class AudioMixer {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private meter: AnalyserNode | null = null;
  private readonly chains = new WeakMap<HTMLMediaElement, Chain>();
  private readonly buffer: Float32Array<ArrayBuffer> = new Float32Array(2048);
  private clipped = false;

  /** Starts the audio context (call from a user action, e.g. pressing play). */
  start(): void {
    if (this.context === null) {
      const context = new AudioContext({ latencyHint: 'playback' });
      const master = context.createGain();
      const meter = context.createAnalyser();
      meter.fftSize = 2048;
      master.connect(meter);
      meter.connect(context.destination);
      this.context = context;
      this.master = master;
      this.meter = meter;
    }
    if (this.context.state === 'suspended') {
      void this.context.resume();
    }
  }

  /** Routes a sound player through its own gain and EQ (once; it stays routed). */
  route(element: HTMLMediaElement): void {
    const context = this.context;
    const master = this.master;
    if (context === null || master === null || this.chains.has(element)) {
      return;
    }
    const source = context.createMediaElementSource(element);
    const gain = context.createGain();
    const low = context.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 120;
    const mid = context.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.value = 1000;
    mid.Q.value = 0.9;
    const high = context.createBiquadFilter();
    high.type = 'highshelf';
    high.frequency.value = 8000;
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(gain);
    gain.connect(low);
    low.connect(mid);
    mid.connect(high);
    high.connect(analyser);
    analyser.connect(master);
    this.chains.set(element, { gain, low, mid, high, analyser });
  }

  isRouted(element: HTMLMediaElement): boolean {
    return this.chains.has(element);
  }

  /** Sets a player's level (linear) and EQ (dB), gliding to them. */
  set(element: HTMLMediaElement, gain: number, eq: Eq): void {
    const chain = this.chains.get(element);
    const context = this.context;
    if (chain === undefined || context === null) {
      return;
    }
    const now = context.currentTime;
    chain.gain.gain.setTargetAtTime(gain, now, GLIDE_SECONDS);
    chain.low.gain.setTargetAtTime(eq.low, now, GLIDE_SECONDS);
    chain.mid.gain.setTargetAtTime(eq.mid, now, GLIDE_SECONDS);
    chain.high.gain.setTargetAtTime(eq.high, now, GLIDE_SECONDS);
  }

  /** A player's current loudness after its gain (RMS, dBFS); -Infinity when silent or unrouted. */
  level(element: HTMLMediaElement): number {
    const chain = this.chains.get(element);
    return chain === undefined ? -Infinity : rmsDb(chain.analyser, this.buffer);
  }

  /** The master's peak (dBFS) since the last read, and whether it has ever clipped. */
  readMeter(): { readonly peakDb: number; readonly clipped: boolean } {
    if (this.meter === null) {
      return { peakDb: -Infinity, clipped: this.clipped };
    }
    this.meter.getFloatTimeDomainData(this.buffer);
    let peak = 0;
    for (const sample of this.buffer) {
      peak = Math.max(peak, Math.abs(sample));
    }
    const peakDb = gainToDb(peak);
    this.clipped ||= peakDb >= CLIP_DB;
    return { peakDb, clipped: this.clipped };
  }

  resetClip(): void {
    this.clipped = false;
  }

  close(): void {
    void this.context?.close();
    this.context = null;
  }
}

function rmsDb(analyser: AnalyserNode, buffer: Float32Array<ArrayBuffer>): number {
  const view = buffer.subarray(0, analyser.fftSize);
  analyser.getFloatTimeDomainData(view);
  let sum = 0;
  for (const sample of view) {
    sum += sample * sample;
  }
  return gainToDb(Math.sqrt(sum / view.length));
}
