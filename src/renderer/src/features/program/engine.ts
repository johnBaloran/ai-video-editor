/**
 * Timeline playback engine. Each track has two media elements: one plays the current
 * clip while the other is pre-rolled to the next, and they swap at the cut. A master clock owns
 * time; elements that drift from it are corrected. The top visible video track is drawn to a
 * canvas; audio comes from audio tracks only (video elements are always muted).
 *
 * A WebGL colour stage will replace this; for now frames are drawn with 2D canvas drawImage,
 * which also applies the clip's display rotation.
 */
import { MaskStore } from '../masks/mask-store';
import type { MaskImages } from '../masks/mask-store';
import { toFrames } from '../../../../shared/brand';
import { mediaUrl } from '../../../../shared/media-urls';
import type { MediaItem } from '../../../../shared/model/media';
import type {
  Clip,
  SequenceTimeline,
  Track,
  Transform,
  TextItem,
} from '../../../../shared/model/timeline';
import { placement } from '../../../../shared/timeline/transform';
import { clipGain, dbToGain } from '../../../../shared/timeline/audio-mix';
import { effectState, NO_EFFECT } from '../../../../shared/timeline/effects';
import { sequenceDuration } from '../../../../shared/timeline/invariants';
import { drawText } from '../text/draw-text';
import { AudioMixer } from './audio-graph';
import { LutCache } from './lut-cache';
import { playedFrames, speedAt } from '../../../../shared/timeline/speed';
import { framesBeforeCut, transitionWindow } from '../../../../shared/timeline/transitions';
import {
  BLOCK_COLUMNS,
  BLOCK_ROWS,
  crossfadeGains,
  transitionAt,
  transitionMix,
} from './transition-mix';
import type { Mix, SideDraw } from './transition-mix';
import { isNeutral } from '../../../../shared/colour/grade';
import type { ColourParams } from '../../../../shared/colour/grade';
import { GradeRenderer } from './grade-renderer';
import { mediaFacts } from '../../../../shared/timeline/media-facts';
import type { MediaFacts } from '../../../../shared/timeline/media-facts';
import { framesToSeconds } from '../../../../shared/time';
import {
  clipAt,
  clipsOnTrack,
  elapsedAtFrame,
  expectedSourceSeconds,
  frameAtElapsed,
  nextClipAfter,
  sourceSeconds,
  visibleVideoTracks,
} from './schedule';
import type { SeekTarget } from './schedule';

const DRIFT_CHECK_MS = 250;
/** Around the sequence frame (Tailwind neutral-900, the panel background). */
const PANEL_COLOUR = '#171717';
/** Within this (seconds) an element runs at normal speed. */
const DRIFT_TOLERANCE = 0.02;
/** Beyond this, nudging speed would take too long: seek instead. */
const DRIFT_SEEK = 0.25;
/** Largest speed nudge (±5% is neither audible nor visible). */
const MAX_NUDGE = 0.05;
/**
 * The next clip starts playing this long before its cut, silent and unseen, so it is already
 * running at the cut (play() takes ~0.1 s to get going). Meanwhile it may change speed freely.
 */
const LEAD_SECONDS = 0.5;
/** Other tracks louder than this make a ducking clip duck. */
const DUCK_THRESHOLD_DB = -45;
/** How quickly ducking moves (seconds to settle). */
const DUCK_SECONDS = 0.25;
const FLAT_EQ = { low: 0, mid: 0, high: 0 } as const;
const MAX_LEAD_NUDGE = 0.3;

type LayerSource = HTMLVideoElement | HTMLImageElement;

/** One picture in the composite: a playing video frame or a still. */
interface Layer {
  readonly source: LayerSource;
  /** The picture's display size. */
  readonly width: number;
  readonly height: number;
  readonly clip: Clip | undefined;
  /** The person mask for this frame, when the clip uses one. */
  readonly mask: MaskImages | null;
}

/** What a track contributes to the frame: one picture, or two mid-transition. */
type Entry =
  | { readonly kind: 'layer'; readonly layer: Layer }
  | { readonly kind: 'text'; readonly item: TextItem; readonly frame: number }
  | {
      readonly kind: 'transition';
      readonly from: Layer | null;
      readonly to: Layer | null;
      readonly mix: Mix;
    };

const PLAIN: SideDraw = { alpha: 1, scale: 1, blur: 0 };

interface Slot {
  readonly element: HTMLMediaElement;
  clipId: string | null;
  url: string | null;
  /** An idle slot already running (silent, unseen) towards its cut. */
  running: boolean;
}

interface TrackPlayer {
  readonly track: Track;
  readonly slots: [Slot, Slot];
  /** Index of the slot playing (or showing) the current clip. */
  active: 0 | 1;
  /**
   * During a transition after its cut: the idle slot is the outgoing clip, still playing until
   * this sequence frame (null otherwise).
   */
  outgoingUntil: number | null;
}

export interface EngineCallbacks {
  /** The frame on screen changed (during playback). */
  readonly onFrame: (frame: number) => void;
  /** Playback stopped by itself (end of sequence). */
  readonly onStop: (frame: number) => void;
}

export interface SyncStats {
  /** Largest clock-vs-element difference seen while playing, in ms (picture and sound). */
  readonly maxDriftMs: number;
  /** Drift corrections made (re-seeks). */
  readonly corrections: number;
}

function other(index: 0 | 1): 0 | 1 {
  return index === 0 ? 1 : 0;
}

export class PlaybackEngine {
  private sequence: SequenceTimeline | null = null;
  private items = new Map<string, MediaItem>();
  private facts = new Map<string, MediaFacts>();
  private readonly stills = new Map<string, HTMLImageElement>();
  private readonly players = new Map<string, TrackPlayer>();
  private playing = false;
  private startFrame = 0;
  private startTime = 0;
  private frame = 0;
  private lastDriftCheck = 0;
  private raf: number | null = null;
  private drawQueued = false;
  private stats = { maxDriftMs: 0, corrections: 0 };
  private previewTransform: { clipId: string; transform: Transform } | null = null;
  private previewColour: { clipId: string; colour: ColourParams } | null = null;
  private previewOpacity: { clipId: string; opacity: number } | null = null;
  private readonly mixer = new AudioMixer();
  private readonly luts = new LutCache(() => {
    this.requestDraw();
  });
  private readonly ducks = new WeakMap<HTMLMediaElement, { factor: number; at: number }>();
  private compareSplit: number | null = null;
  private readonly masks = new MaskStore(() => {
    this.requestDraw();
  });
  /** Scratch canvas for drawing a person in front of what's above them. */
  private frontCanvas: HTMLCanvasElement | null = null;
  /** Created on first use; null if WebGL 2 is unavailable (clips then show ungraded). */
  private grader: GradeRenderer | null | undefined = undefined;
  /** Invalidates the start-up of an earlier play() call. */
  private playToken = 0;
  /** Whether the clock has been aligned to the media's real output this play. */
  private calibrated = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: EngineCallbacks,
  ) {}

  get isPlaying(): boolean {
    return this.playing;
  }

  get currentFrame(): number {
    return this.frame;
  }

  syncStats(): SyncStats {
    return { ...this.stats };
  }

  /** New sequence or library data. Keeps playing from the current frame if it was playing. */
  update(sequence: SequenceTimeline, media: readonly MediaItem[]): void {
    this.sequence = sequence;
    this.items = new Map(media.map((item) => [item.id, item]));
    this.facts = new Map();
    for (const item of media) {
      const facts = mediaFacts(item.id, item.info, item.role);
      if (facts !== undefined) {
        this.facts.set(item.id, facts);
      }
    }
    this.syncTracks(sequence);
    if (this.playing) {
      this.play(this.frame);
    } else {
      this.seek(this.frame);
    }
  }

  /** Shows `frame` paused (frame-centre seeks, so the exact frame is displayed). */
  seek(frame: number): void {
    if (this.playing) {
      this.stopElements();
      this.playing = false;
    }
    this.frame = frame;
    for (const player of this.players.values()) {
      player.outgoingUntil = null;
      const clip = this.clipFor(player, frame);
      const slot = player.slots[player.active];
      if (clip === undefined) {
        slot.element.pause();
        slot.clipId = null;
      } else {
        this.load(slot, clip, frame, 'centre');
      }
      // Inside a transition both pictures are needed: put the other clip on the idle slot.
      this.loadPartner(player, frame);
    }
    this.requestDraw();
  }

  play(fromFrame: number): void {
    const sequence = this.sequence;
    if (sequence === null) {
      return;
    }
    this.stopElements();
    // Sound runs through the mix graph from the first play (a user action starts audio).
    this.mixer.start();
    for (const player of this.players.values()) {
      if (player.track.kind === 'audio') {
        for (const slot of player.slots) {
          this.mixer.route(slot.element);
        }
      }
    }
    this.playing = true;
    this.frame = fromFrame;
    this.startFrame = fromFrame;
    this.stats = { maxDriftMs: 0, corrections: 0 };
    const token = ++this.playToken;
    const starts: Promise<unknown>[] = [];
    for (const player of this.players.values()) {
      const clip = this.clipFor(player, fromFrame);
      const slot = player.slots[player.active];
      if (clip !== undefined) {
        this.load(slot, clip, fromFrame, 'start');
        starts.push(slot.element.play().catch(() => undefined));
      } else {
        slot.clipId = null;
      }
      // Starting after a transition's cut: the outgoing clip plays on beside it until the end.
      const partner = this.loadPartner(player, fromFrame);
      if (partner !== null && partner.role === 'outgoing') {
        const idle = player.slots[other(player.active)];
        starts.push(idle.element.play().catch(() => undefined));
        player.outgoingUntil = partner.until;
      } else {
        this.prepareNext(player, fromFrame);
      }
    }
    this.calibrated = false;
    // Start the clock when the elements are actually running (play() takes a moment), so
    // picture and sound begin in step with it instead of chasing it.
    void Promise.all(starts).then(() => {
      if (this.playing && token === this.playToken) {
        this.startTime = performance.now();
        this.lastDriftCheck = this.startTime;
        this.loop();
      }
    });
  }

  pause(): void {
    if (!this.playing) {
      return;
    }
    this.playing = false;
    this.stopElements();
    // Land exactly on the frame that was showing.
    this.seek(this.frame);
  }

  destroy(): void {
    this.mixer.close();
    this.playing = false;
    if (this.raf !== null) {
      cancelAnimationFrame(this.raf);
    }
    for (const player of this.players.values()) {
      for (const slot of player.slots) {
        this.release(slot);
      }
    }
    this.players.clear();
  }

  // --- internals ------------------------------------------------------------------------------

  private syncTracks(sequence: SequenceTimeline): void {
    const ids = new Set(sequence.tracks.map((track) => track.id));
    for (const [id, player] of this.players) {
      if (!ids.has(id)) {
        player.slots.forEach((slot) => {
          this.release(slot);
        });
        this.players.delete(id);
      }
    }
    for (const track of sequence.tracks) {
      const existing = this.players.get(track.id);
      if (existing === undefined) {
        this.players.set(track.id, {
          track,
          slots: [this.createSlot(track), this.createSlot(track)],
          active: 0,
          outgoingUntil: null,
        });
      } else {
        this.players.set(track.id, { ...existing, track });
      }
      const player = this.players.get(track.id);
      if (player !== undefined) {
        this.applyMute(player);
      }
    }
  }

  /** Pictures are silent; sound comes from the active slot of an unmuted audio track. */
  /** Crossfades: both sides audible, at equal-power levels, while a crossfade plays. */
  /**
   * Sound levels for this frame: each player's clip gain, level keyframes and fades, times any
   * crossfade, lowered while other tracks have sound if the clip ducks; EQ from the clip.
   */
  private mixSound(player: TrackPlayer, frame: number, now: number): void {
    const sequence = this.sequence;
    if (player.track.kind !== 'audio' || sequence === null) {
      return;
    }
    const transition = transitionAt(sequence, player.track.id, frame);
    const gains = transition === null ? null : crossfadeGains(transition.progress);
    player.slots.forEach((slot, index) => {
      const clip = sequence.clips.find((candidate) => candidate.id === slot.clipId);
      let base: number;
      if (transition !== null && gains !== null) {
        base =
          slot.clipId === transition.outgoing.id
            ? gains.from
            : slot.clipId === transition.incoming.id
              ? gains.to
              : 0;
      } else {
        base = index === player.active ? 1 : 0;
      }
      slot.element.muted = player.track.muted || base === 0;
      const level =
        clip === undefined ? 0 : base * clipGain(clip.audio, frame - clip.start, clip.duration);
      const duck = this.duckFactor(slot, player, clip, now);
      const eq = clip?.audio?.eq ?? FLAT_EQ;
      slot.element.volume = this.mixer.isRouted(slot.element) ? 1 : Math.min(1, level * duck);
      this.mixer.set(slot.element, level * duck, eq);
    });
  }

  /** Smoothed ducking for a player: towards -duckDb while other tracks have sound, else 1. */
  private duckFactor(slot: Slot, player: TrackPlayer, clip: Clip | undefined, now: number): number {
    const duckDb = clip?.audio?.duckDb ?? 0;
    const previous = this.ducks.get(slot.element) ?? { factor: 1, at: now };
    let target = 1;
    if (duckDb > 0) {
      const others = [...this.players.values()].filter(
        (other) => other !== player && other.track.kind === 'audio' && !other.track.muted,
      );
      const loudest = Math.max(
        -Infinity,
        ...others.flatMap((other) =>
          other.slots.map((candidate) => this.mixer.level(candidate.element)),
        ),
      );
      target = loudest > DUCK_THRESHOLD_DB ? dbToGain(0 - duckDb) : 1;
    }
    const step = Math.min(1, Math.max(0, now - previous.at) / 1000 / DUCK_SECONDS);
    const factor = previous.factor + (target - previous.factor) * step;
    this.ducks.set(slot.element, { factor, at: now });
    return factor;
  }

  /** The master meter: peak level (dBFS) and whether it has clipped since the last reset. */
  meterReading(): { readonly peakDb: number; readonly clipped: boolean } {
    return this.mixer.readMeter();
  }

  resetClipWarning(): void {
    this.mixer.resetClip();
  }

  private applyMute(player: TrackPlayer): void {
    player.slots.forEach((slot, index) => {
      slot.element.muted =
        player.track.kind === 'video' || player.track.muted || index !== player.active;
    });
  }

  private createSlot(track: Track): Slot {
    const element = document.createElement(track.kind === 'video' ? 'video' : 'audio');
    element.preload = 'auto';
    element.crossOrigin = 'anonymous';
    if (element instanceof HTMLVideoElement) {
      element.playsInline = true;
      element.addEventListener('seeked', () => {
        this.requestDraw();
      });
      element.addEventListener('loadeddata', () => {
        this.requestDraw();
      });
    }
    this.host.appendChild(element);
    return { element, clipId: null, url: null, running: false };
  }

  private release(slot: Slot): void {
    slot.element.pause();
    slot.element.removeAttribute('src');
    slot.element.load();
    slot.element.remove();
  }

  /**
   * How early a clip's slot starts running before its cut: enough to settle, and for a
   * transition, the half of it that plays before the cut.
   */
  private leadSeconds(clip: Clip): number {
    const rate = this.sequence?.sequence.frameRate;
    if (clip.transition === undefined || rate === undefined) {
      return LEAD_SECONDS;
    }
    return Math.max(
      LEAD_SECONDS,
      framesToSeconds(toFrames(framesBeforeCut(clip.transition)), rate) + 0.25,
    );
  }

  /**
   * Inside a transition, loads the other clip (outgoing or incoming) on the idle slot at the
   * matching moment of its media — beyond its out point or before its in point.
   */
  private loadPartner(
    player: TrackPlayer,
    frame: number,
  ): { readonly role: 'outgoing' | 'incoming'; readonly until: number } | null {
    const sequence = this.sequence;
    if (sequence === null) {
      return null;
    }
    const active = transitionAt(sequence, player.track.id, frame);
    if (active === null) {
      return null;
    }
    const current = player.slots[player.active];
    const role = current.clipId === active.incoming.id ? 'outgoing' : 'incoming';
    const partner = role === 'outgoing' ? active.outgoing : active.incoming;
    const facts = this.facts.get(partner.mediaId);
    const url = this.urlFor(partner);
    const window = transitionWindow(active.incoming);
    if (this.isStill(partner) || facts === undefined || url === null || window === null) {
      return null;
    }
    const idle = player.slots[other(player.active)];
    if (idle.url !== url) {
      idle.element.src = url;
      idle.url = url;
    }
    idle.clipId = partner.id;
    idle.running = false;
    idle.element.playbackRate = speedAt(partner.speed, frame - partner.start);
    const rate = sequence.sequence.frameRate;
    idle.element.currentTime = Math.max(
      0,
      framesToSeconds(partner.sourceIn, facts.rate) +
        (playedFrames(partner.speed, frame - partner.start + 0.5) * rate.den) / rate.num,
    );
    return { role, until: window.end };
  }

  private clipFor(player: TrackPlayer, frame: number): Clip | undefined {
    return clipAt(this.playable(player.track.id), frame);
  }

  /** A track's clips that a media element plays: stills are drawn directly, not played. */
  private playable(trackId: string): Clip[] {
    return this.sequence === null
      ? []
      : clipsOnTrack(this.sequence, trackId).filter((clip) => !this.isStill(clip));
  }

  private isStill(clip: Clip): boolean {
    return this.facts.get(clip.mediaId)?.still === true;
  }

  /** The decoded picture for a still (loaded once, then cached); null until it's ready. */
  private stillImage(mediaId: string): HTMLImageElement | null {
    const cached = this.stills.get(mediaId);
    if (cached !== undefined) {
      return cached.complete && cached.naturalWidth > 0 ? cached : null;
    }
    const item = this.items.get(mediaId);
    if (item === undefined || item.status === 'missing') {
      return null;
    }
    const image = new Image();
    image.decoding = 'async';
    // Same as the video elements: a CORS load keeps the canvas readable (no tainting).
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      this.requestDraw();
    };
    image.src = mediaUrl('source', mediaId);
    this.stills.set(mediaId, image);
    return null;
  }

  private urlFor(clip: Clip): string | null {
    const item = this.items.get(clip.mediaId);
    if (item === undefined || item.status === 'missing') {
      return null;
    }
    // Sound clips set to reduce noise play the cleaned copy once it's ready.
    const denoised = item.derived.denoised;
    const onAudioTrack =
      this.sequence?.tracks.find((track) => track.id === clip.trackId)?.kind === 'audio';
    if (onAudioTrack && clip.audio?.denoise === true && denoised?.status === 'ready') {
      return mediaUrl('denoised', item.id, denoised.version);
    }
    const proxy = item.derived.proxy;
    // Proxies only where the original may not play well.
    return item.proxyRecommended && proxy?.status === 'ready'
      ? mediaUrl('proxy', item.id, proxy.version)
      : mediaUrl('source', item.id);
  }

  /** Points a slot at `clip`, positioned for sequence frame `frame`. */
  private load(slot: Slot, clip: Clip, frame: number, target: SeekTarget): void {
    const facts = this.facts.get(clip.mediaId);
    const url = this.urlFor(clip);
    if (facts === undefined || url === null || this.sequence === null) {
      slot.clipId = null;
      return;
    }
    if (slot.url !== url) {
      slot.element.src = url;
      slot.url = url;
    }
    slot.clipId = clip.id;
    slot.running = false;
    slot.element.playbackRate = speedAt(clip.speed, frame - clip.start);
    slot.element.currentTime = sourceSeconds(
      clip,
      frame,
      this.sequence.sequence.frameRate,
      facts,
      target,
    );
  }

  /** Pre-rolls the clip after `frame` on the idle slot, paused at its first frame. */
  private prepareNext(player: TrackPlayer, frame: number): void {
    if (this.sequence === null) {
      return;
    }
    const current = this.clipFor(player, frame);
    const next = nextClipAfter(
      this.playable(player.track.id),
      current === undefined ? frame : current.start + current.duration - 1,
    );
    const idle = player.slots[other(player.active)];
    idle.element.pause();
    if (next === undefined) {
      idle.clipId = null;
      return;
    }
    this.load(idle, next, next.start, 'start');
    // Position it LEAD_SECONDS before its in-point (or at the start of the media) for the lead-in.
    const facts = this.facts.get(next.mediaId);
    if (facts !== undefined && idle.clipId === next.id) {
      const inPoint = framesToSeconds(next.sourceIn, facts.rate);
      idle.element.currentTime = Math.max(
        0,
        inPoint - this.leadSeconds(next) * speedAt(next.speed, 0),
      );
      idle.element.playbackRate = speedAt(next.speed, 0);
    }
  }

  /** Starts the idle slot early and steers it to reach its in-point exactly at the cut. */
  private leadIn(player: TrackPlayer, now: number): void {
    const idle = player.slots[other(player.active)];
    const sequence = this.sequence;
    const next = sequence?.clips.find((clip) => clip.id === idle.clipId);
    const facts = next === undefined ? undefined : this.facts.get(next.mediaId);
    if (sequence === null || next === undefined || facts === undefined) {
      return;
    }
    const rate = sequence.sequence.frameRate;
    const untilCut =
      (this.startTime + elapsedAtFrame(this.startFrame, next.start, rate) - now) / 1000;
    const inPoint = framesToSeconds(next.sourceIn, facts.rate);
    // Before its cut the incoming clip runs at its starting speed.
    const startSpeed = speedAt(next.speed, 0);
    const expected = inPoint - untilCut * startSpeed;
    if (!idle.running) {
      if (untilCut <= Math.min(this.leadSeconds(next), inPoint / startSpeed) && untilCut > 0) {
        idle.running = true;
        void idle.element.play().catch(() => undefined);
      }
      return;
    }
    if (idle.element.readyState >= 2 && !idle.element.paused) {
      const drift = idle.element.currentTime - expected;
      idle.element.playbackRate =
        startSpeed * (1 - Math.max(-MAX_LEAD_NUDGE, Math.min(MAX_LEAD_NUDGE, drift * 3)));
    }
  }

  private stopElements(): void {
    if (this.raf !== null) {
      cancelAnimationFrame(this.raf);
      this.raf = null;
    }
    for (const player of this.players.values()) {
      player.slots.forEach((slot) => {
        slot.element.pause();
        slot.running = false;
        slot.element.playbackRate = 1;
      });
    }
  }

  private loop(): void {
    this.raf = requestAnimationFrame((now) => {
      this.raf = null;
      if (this.playing) {
        this.tick(now);
        this.loop();
      }
    });
  }

  private tick(now: number): void {
    const sequence = this.sequence;
    if (sequence === null) {
      return;
    }
    const rate = sequence.sequence.frameRate;
    const frame = frameAtElapsed(this.startFrame, now - this.startTime, rate);
    const end = sequenceDuration(sequence);
    if (frame >= end) {
      this.frame = Math.max(0, end - 1);
      this.playing = false;
      this.stopElements();
      this.seek(this.frame);
      this.callbacks.onStop(this.frame);
      return;
    }
    const checkDrift = now - this.lastDriftCheck >= DRIFT_CHECK_MS;
    if (checkDrift) {
      this.lastDriftCheck = now;
      if (!this.calibrated) {
        this.calibrate(now);
        return;
      }
    }
    for (const player of this.players.values()) {
      this.advance(player, frame, now, checkDrift);
      this.mixSound(player, frame, now);
    }
    // Never step backwards (calibration can move the clock back a few frames).
    if (frame > this.frame) {
      this.frame = frame;
      this.callbacks.onFrame(frame);
    }
    this.draw();
  }

  /** Keeps a track's slots in step with the clock: swaps at cuts, starts/stops, corrects drift. */
  private advance(player: TrackPlayer, frame: number, now: number, checkDrift: boolean): void {
    const clip = this.clipFor(player, frame);
    const active = player.slots[player.active];
    if ((clip?.id ?? null) !== active.clipId) {
      const idle = player.slots[other(player.active)];
      if (idle.clipId !== null && idle.clipId === clip?.id) {
        // The cut: the pre-rolled slot takes over on this refresh. It is
        // normally already running from its lead-in.
        if (!idle.running) {
          void idle.element.play().catch(() => undefined);
        }
        idle.running = false;
        const transition = clip.transition;
        player.active = other(player.active);
        this.applyMute(player);
        if (transition !== undefined) {
          // The outgoing clip plays on through the second half of the transition.
          player.outgoingUntil = clip.start + transition.duration - framesBeforeCut(transition);
          return;
        }
        active.element.pause();
      } else {
        active.element.pause();
        if (clip === undefined) {
          active.clipId = null;
        } else {
          this.load(active, clip, frame, 'start');
          void active.element.play().catch(() => undefined);
        }
      }
      this.prepareNext(player, frame);
      return;
    }
    if (player.outgoingUntil !== null) {
      if (frame < player.outgoingUntil) {
        return; // the idle slot is still the outgoing side of a transition
      }
      player.outgoingUntil = null;
      player.slots[other(player.active)].element.pause();
      this.prepareNext(player, frame);
      return;
    }
    this.leadIn(player, now);
    if (clip?.speed !== undefined && clip.speed.keys.length > 1 && !checkDrift) {
      // A ramp: follow the speed curve every frame (drift is checked on its own schedule).
      active.element.playbackRate = speedAt(clip.speed, frame - clip.start);
    }
    if (clip === undefined || !checkDrift || this.sequence === null) {
      return;
    }
    const facts = this.facts.get(clip.mediaId);
    if (facts === undefined || active.element.readyState < 2) {
      return;
    }
    const rate = this.sequence.sequence.frameRate;
    const elapsed =
      (now - this.startTime - elapsedAtFrame(this.startFrame, clip.start, rate)) / 1000;
    const expected = expectedSourceSeconds(clip, facts, elapsed, rate);
    const drift = active.element.currentTime - expected; // negative: behind the clock
    this.stats.maxDriftMs = Math.max(this.stats.maxDriftMs, Math.abs(drift) * 1000);
    // The clip's own speed at this frame (ramps change it as they play), times any nudge.
    const speed = speedAt(clip.speed, frame - clip.start);
    if (Math.abs(drift) > DRIFT_SEEK) {
      active.element.currentTime = expected;
      active.element.playbackRate = speed;
      this.stats.corrections++;
    } else if (Math.abs(drift) > DRIFT_TOLERANCE) {
      // Converge over about a second by running slightly fast or slow.
      active.element.playbackRate =
        speed * (1 - Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, drift / speed)));
    } else {
      active.element.playbackRate = speed;
    }
  }

  /**
   * Media starts a little after play() resolves (output latency). Once everything is running,
   * shift the clock to where the media really is, so the clock follows what is seen and heard.
   */
  private calibrate(now: number): void {
    const sequence = this.sequence;
    if (sequence === null) {
      return;
    }
    const rate = sequence.sequence.frameRate;
    const lags: number[] = [];
    for (const player of this.players.values()) {
      const slot = player.slots[player.active];
      const clip = this.sequence?.clips.find((candidate) => candidate.id === slot.clipId);
      const facts = clip === undefined ? undefined : this.facts.get(clip.mediaId);
      if (
        clip === undefined ||
        facts === undefined ||
        slot.element.paused ||
        slot.element.readyState < 3
      ) {
        continue;
      }
      const elapsed =
        (now - this.startTime - elapsedAtFrame(this.startFrame, clip.start, rate)) / 1000;
      lags.push(expectedSourceSeconds(clip, facts, elapsed, rate) - slot.element.currentTime);
    }
    this.calibrated = true;
    if (lags.length === 0) {
      return;
    }
    lags.sort((a, b) => a - b);
    const median = lags[Math.floor(lags.length / 2)] ?? 0;
    this.startTime += Math.max(0, median) * 1000;
  }

  private requestDraw(): void {
    if (this.drawQueued || this.playing) {
      return;
    }
    this.drawQueued = true;
    requestAnimationFrame(() => {
      this.drawQueued = false;
      this.draw();
    });
  }

  /**
   * Composites every visible video track's current frame, bottom track first, into the sequence
   * frame (letterboxed in the canvas). Each layer is placed by its transform, graded, and drawn
   * at its opacity, so lower tracks show through transparent or smaller pictures above them.
   */
  private draw(): void {
    const sequence = this.sequence;
    const context = this.canvas.getContext('2d');
    if (sequence === null || context === null) {
      return;
    }
    const entries: Entry[] = [];
    let waiting = false;
    const frame = this.currentFrame;
    for (const track of visibleVideoTracks(sequence).reverse()) {
      const player = this.players.get(track.id);
      const transition = transitionAt(sequence, track.id, frame);
      if (transition !== null) {
        const from = this.layerFor(player, transition.outgoing);
        const to = this.layerFor(player, transition.incoming);
        waiting ||= from === 'waiting' || to === 'waiting';
        entries.push({
          kind: 'transition',
          from: from === 'waiting' ? null : from,
          to: to === 'waiting' ? null : to,
          mix: transitionMix(transition.kind, transition.progress),
        });
        this.pushTexts(entries, sequence, track.id, frame);
        continue;
      }
      const clip = clipAt(clipsOnTrack(sequence, track.id), frame);
      const layer = clip === undefined ? null : this.layerFor(player, clip);
      if (layer === 'waiting') {
        waiting = true;
      } else if (layer !== null) {
        entries.push({ kind: 'layer', layer });
      }
      this.pushTexts(entries, sequence, track.id, frame);
    }
    if (waiting) {
      return; // keep the previous frame rather than flash a partial picture while loading
    }
    const { width, height } = this.canvas;
    // The sequence frame (black) sits in the panel (grey), so its shape — e.g. 9:16 — is visible.
    const frameAspect = sequence.sequence.width / sequence.sequence.height;
    const boxWidth = Math.min(width, height * frameAspect);
    const boxHeight = boxWidth / frameAspect;
    const box = {
      left: (width - boxWidth) / 2,
      top: (height - boxHeight) / 2,
      width: boxWidth,
      height: boxHeight,
    };
    context.fillStyle = PANEL_COLOUR;
    context.fillRect(0, 0, width, height);
    const split = this.compareSplit;
    if (split === null) {
      this.composite(context, box, entries, true, null);
      return;
    }
    // Before/after: the ungraded composite on the left of the divider, the graded one on the right.
    const divider = box.left + box.width * split;
    this.composite(context, box, entries, false, { left: box.left, right: divider });
    this.composite(context, box, entries, true, { left: divider, right: box.left + box.width });
    context.fillStyle = 'rgba(255,255,255,0.9)';
    context.fillRect(Math.round(divider) - 1, box.top, 2, box.height);
    context.font = '12px system-ui, sans-serif';
    context.textBaseline = 'top';
    for (const [label, x, align] of [
      ['Before', divider - 8, 'right'],
      ['After', divider + 8, 'left'],
    ] as const) {
      context.textAlign = align;
      context.fillStyle = 'rgba(0,0,0,0.55)';
      const textWidth = context.measureText(label).width;
      context.fillRect(
        align === 'right' ? x - textWidth - 6 : x - 6,
        box.top + 6,
        textWidth + 12,
        20,
      );
      context.fillStyle = '#fff';
      context.fillText(label, x, box.top + 10);
    }
  }

  /** The layers drawn into the frame (optionally only between two x positions), graded or not. */
  private composite(
    context: CanvasRenderingContext2D,
    box: {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    },
    entries: readonly Entry[],
    graded: boolean,
    span: { readonly left: number; readonly right: number } | null,
  ): void {
    context.save();
    context.beginPath();
    const left = span?.left ?? box.left;
    const right = span?.right ?? box.left + box.width;
    context.rect(left, box.top, Math.max(0, right - left), box.height);
    context.clip();
    context.fillStyle = '#000';
    context.fillRect(box.left, box.top, box.width, box.height);
    for (const entry of entries) {
      if (entry.kind === 'layer') {
        this.drawLayer(context, box, entry.layer, graded, PLAIN);
        continue;
      }
      if (entry.kind === 'text') {
        // Text is drawn in sequence pixels, scaled into the frame box.
        const sequence = this.sequence;
        if (sequence !== null) {
          const W = sequence.sequence.width;
          const H = sequence.sequence.height;
          context.save();
          context.translate(box.left, box.top);
          context.scale(box.width / W, box.height / H);
          drawText(context, entry.item, entry.frame, W, H);
          context.restore();
        }
        continue;
      }
      const { from, to, mix } = entry;
      if (mix.from !== null && from !== null) {
        this.drawLayer(context, box, from, graded, mix.from);
      }
      if (mix.to !== null && to !== null) {
        if (mix.blocks === null) {
          this.drawLayer(context, box, to, graded, mix.to);
        } else {
          // Block reveal: the incoming picture only inside the blocks revealed so far.
          context.save();
          context.beginPath();
          const blockWidth = box.width / BLOCK_COLUMNS;
          const blockHeight = box.height / BLOCK_ROWS;
          for (const block of mix.blocks) {
            context.rect(
              box.left + (block % BLOCK_COLUMNS) * blockWidth,
              box.top + Math.floor(block / BLOCK_COLUMNS) * blockHeight,
              blockWidth + 0.5,
              blockHeight + 0.5,
            );
          }
          context.clip();
          this.drawLayer(context, box, to, graded, mix.to);
          context.restore();
        }
      }
      if (mix.overlay !== null && mix.overlay.alpha > 0) {
        context.globalAlpha = mix.overlay.alpha;
        context.fillStyle = mix.overlay.colour;
        context.fillRect(box.left, box.top, box.width, box.height);
      }
    }
    // A person kept in front: their picture again, cut out by the mask, over everything above.
    entries.forEach((entry, index) => {
      if (
        entry.kind === 'layer' &&
        entry.layer.mask !== null &&
        entry.layer.clip?.person?.front === true &&
        index < entries.length - 1
      ) {
        this.drawPersonInFront(context, box, entry.layer, entry.layer.mask, graded);
      }
    });
    context.restore();
  }

  private drawPersonInFront(
    context: CanvasRenderingContext2D,
    box: {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    },
    layer: Layer,
    mask: MaskImages,
    graded: boolean,
  ): void {
    this.frontCanvas ??= document.createElement('canvas');
    const scratch = this.frontCanvas;
    if (scratch.width !== this.canvas.width || scratch.height !== this.canvas.height) {
      scratch.width = this.canvas.width;
      scratch.height = this.canvas.height;
    }
    const front = scratch.getContext('2d');
    if (front === null) {
      return;
    }
    front.globalCompositeOperation = 'source-over';
    front.globalAlpha = 1;
    front.clearRect(0, 0, scratch.width, scratch.height);
    const rect = this.drawLayer(front, box, layer, graded, PLAIN);
    front.globalCompositeOperation = 'destination-in';
    front.globalAlpha = 1;
    front.drawImage(mask.alpha, rect.x, rect.y, rect.w, rect.h);
    front.globalCompositeOperation = 'source-over';
    context.globalAlpha = 1;
    context.drawImage(scratch, 0, 0);
  }

  /** One picture: placed by its transform, graded, at its opacity (and a transition's mix). */
  private drawLayer(
    context: CanvasRenderingContext2D,
    box: {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    },
    { source, width, height, clip, mask }: Layer,
    graded: boolean,
    draw: SideDraw,
  ): { x: number; y: number; w: number; h: number } {
    const clipId = clip?.id ?? '';
    const transform =
      this.previewTransform !== null && this.previewTransform.clipId === clipId
        ? this.previewTransform.transform
        : clip?.transform;
    const colour =
      this.previewColour !== null && this.previewColour.clipId === clipId
        ? this.previewColour.colour
        : clip?.colour;
    const opacity =
      this.previewOpacity !== null && this.previewOpacity.clipId === clipId
        ? this.previewOpacity.opacity
        : (clip?.opacity ?? 1);
    // Placed by the clip's transform (the same maths export uses); overhang is cropped.
    const rect = placement({ width, height }, { width: box.width, height: box.height }, transform);
    const picture =
      !graded || colour === undefined || isNeutral(colour)
        ? source
        : this.graded(source, { width, height }, colour, rect);
    const effect =
      clip === undefined ? NO_EFFECT : effectState(clip.effects, this.currentFrame - clip.start);
    const centreX = box.width / 2;
    const centreY = box.height / 2;
    const shiftX = effect.x * box.width;
    const shiftY = effect.y * box.height;
    const placed = (scale: number): { x: number; y: number; w: number; h: number } => ({
      x: box.left + centreX + shiftX + (rect.left - centreX) * scale,
      y: box.top + centreY + shiftY + (rect.top - centreY) * scale,
      w: rect.width * scale,
      h: rect.height * scale,
    });
    const at = (scale: number, alpha: number): void => {
      const { x, y, w, h } = placed(scale);
      context.globalAlpha = alpha;
      context.drawImage(picture, x, y, w, h);
    };
    const scale = draw.scale * effect.scale;
    context.filter = effect.blur > 0 ? `blur(${(effect.blur * box.width).toFixed(1)}px)` : 'none';
    at(scale, opacity * draw.alpha);
    // Zoom blur: fainter, larger copies trailing the zoom.
    for (const step of draw.blur > 0 ? [1, 2] : []) {
      at(scale * (1 + 0.05 * step * draw.blur), opacity * draw.alpha * 0.3 * draw.blur);
    }
    context.filter = 'none';
    if (mask?.fill !== null && mask?.fill !== undefined) {
      // Silhouette: the person filled white or see-through grey.
      const { x, y, w, h } = placed(scale);
      context.globalAlpha = opacity * draw.alpha;
      context.drawImage(mask.fill, x, y, w, h);
    }
    if (effect.flash > 0) {
      // Flash: a white wash over this picture only.
      const { x, y, w, h } = placed(scale);
      context.globalAlpha = effect.flash * opacity * draw.alpha;
      context.fillStyle = '#fff';
      context.fillRect(x, y, w, h);
    }
    return placed(scale);
  }

  /** Text items on a track that are showing at `frame` (drawn above the track's video). */
  private pushTexts(
    entries: Entry[],
    sequence: SequenceTimeline,
    trackId: string,
    frame: number,
  ): void {
    for (const item of sequence.texts) {
      if (item.trackId === trackId && frame >= item.start && frame < item.start + item.duration) {
        entries.push({ kind: 'text', item, frame: frame - item.start });
      }
    }
  }

  /** What a clip shows on a track right now: its picture, 'waiting' while loading, or null. */
  private layerFor(player: TrackPlayer | undefined, clip: Clip): Layer | 'waiting' | null {
    if (this.isStill(clip)) {
      const image = this.stillImage(clip.mediaId);
      return image === null
        ? 'waiting'
        : {
            source: image,
            width: image.naturalWidth,
            height: image.naturalHeight,
            clip,
            mask: null,
          };
    }
    const slot = player?.slots.find((candidate) => candidate.clipId === clip.id);
    if (slot === undefined || !(slot.element instanceof HTMLVideoElement)) {
      return null;
    }
    const video = slot.element;
    if (video.readyState < 2 || video.videoWidth === 0) {
      return 'waiting';
    }
    return {
      source: video,
      width: video.videoWidth,
      height: video.videoHeight,
      clip,
      mask: this.maskFor(clip, video),
    };
  }

  /** The person mask for the frame a clip's video is showing (null if it doesn't use one). */
  private maskFor(clip: Clip, video: HTMLVideoElement): MaskImages | null {
    const item = this.items.get(clip.mediaId);
    if (clip.person === undefined || item === undefined) {
      return null;
    }
    const frame = this.masks.frameAt(item, video.currentTime);
    return frame === null ? null : this.masks.get(clip.id, item, frame, clip.person);
  }

  /** Before/after split at a fraction of the frame width (0–1), or null to turn it off. */
  setCompareSplit(split: number | null): void {
    this.compareSplit = split === null ? null : Math.min(1, Math.max(0, split));
    this.requestDraw();
  }

  /** Shows an opacity live while its slider moves, before it's committed as an edit. */
  setPreviewOpacity(clipId: string, opacity: number | null): void {
    this.previewOpacity = opacity === null ? null : { clipId, opacity };
    this.requestDraw();
  }

  /** The frame through its grade, rendered no larger than it's shown or than the video is. */
  private graded(
    source: LayerSource,
    size: { readonly width: number; readonly height: number },
    colour: ColourParams,
    rect: { readonly width: number; readonly height: number },
  ): LayerSource | HTMLCanvasElement {
    if (this.grader === undefined) {
      this.grader = GradeRenderer.create();
    }
    if (this.grader === null) {
      return source;
    }
    const shrink = Math.min(1, size.width / rect.width, size.height / rect.height);
    return this.grader.render(
      source,
      colour,
      rect.width * shrink,
      rect.height * shrink,
      this.luts.source,
      this.luts.version,
    );
  }

  /** Shows a grade live while a slider moves, before it's committed as an edit. */
  setPreviewColour(clipId: string, colour: ColourParams | null): void {
    this.previewColour = colour === null ? null : { clipId, colour };
    this.requestDraw();
  }

  /** Shows a transform live while it's being dragged, before it's committed as an edit. */
  setPreviewTransform(clipId: string, transform: Transform | null): void {
    this.previewTransform = transform === null ? null : { clipId, transform };
    this.requestDraw();
  }

  /** The visible video clip at the current frame (what dragging in the viewer moves). */
  topVideoClipId(): string | null {
    const sequence = this.sequence;
    if (sequence === null) {
      return null;
    }
    for (const track of visibleVideoTracks(sequence)) {
      const player = this.players.get(track.id);
      const slot = player?.slots[player.active];
      if (slot?.clipId !== null && slot?.clipId !== undefined) {
        return slot.clipId;
      }
    }
    return null;
  }
}
