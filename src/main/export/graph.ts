/**
 * Export: the timeline as one FFmpeg command, built purely from the same functions the preview
 * draws with (placement, the compiled grade LUT, transition and effect maths, the sound mix).
 * No I/O here — it returns the arguments and the LUT files the command needs.
 */
import { GREY_FILL, isNeutralPerson } from '../../shared/masks/person';
import { maskKey } from './mask-video';
import { compileLut, cubeFile, isNeutral, sampleLut } from '../../shared/colour/grade';
import type { LutSource } from '../../shared/colour/grade';
import { hlgToRec709 } from '../../shared/colour/hlg';
import type { ExportSettings } from '../../shared/export/settings';
import { displaySize } from '../../shared/model/media';
import type { MediaInfo } from '../../shared/model/media';
import type {
  AudioParams,
  Clip,
  Effect,
  SequenceTimeline,
  Track,
  TransitionKind,
} from '../../shared/model/timeline';
import { framesToSeconds } from '../../shared/time';
import type { MediaFacts } from '../../shared/timeline/media-facts';
import { playedFrames } from '../../shared/timeline/speed';
import { placement } from '../../shared/timeline/transform';
import { framesBeforeCut, outgoingClip } from '../../shared/timeline/transitions';
import { sequenceDuration } from '../../shared/timeline/invariants';
import { escapeFilterValue } from '../media/derive';

export interface ExportMedia {
  readonly path: string;
  /** The noise-reduced copy of the sound, when one is ready. */
  readonly denoisedPath: string | null;
  readonly info: MediaInfo;
  readonly facts: MediaFacts;
}

export interface GraphInput {
  readonly sequence: SequenceTimeline;
  readonly media: ReadonlyMap<string, ExportMedia>;
  readonly settings: ExportSettings;
  readonly output: string;
  /** Where the LUT files for this export are written (grade LUTs, the HLG LUT). */
  readonly lutDir: string;
  readonly luts?: LutSource;
  readonly encoder: 'hardware' | 'software';
  /** Each text item's ffconcat list of app-drawn pictures (see writeTextFrames). */
  readonly texts?: ReadonlyMap<string, string>;
  /** Frames of a text item's pictures to skip (a chunk that starts partway through it). */
  readonly textOffsets?: ReadonlyMap<string, number>;
  /** Render the picture, the sound, or both (chunked export renders them separately). */
  readonly parts?: 'both' | 'video' | 'audio';
  /** Person-mask videos by maskKey (see mask-video.ts). */
  readonly masks?: ReadonlyMap<string, string>;
}

export interface ExportGraph {
  readonly args: string[];
  readonly files: readonly { readonly path: string; readonly content: string }[];
  readonly durationSeconds: number;
}

/** Numbers in expressions: plain decimals (never exponent notation). */
const num = (value: number): string => {
  const fixed = value.toFixed(6);
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
};
const GOLDEN = 0.6180339887498949;
const BLOCK_COLUMNS = 8;
const BLOCK_ROWS = 5;

/** Clips joined by transitions on one track, played as one stream. */
interface Run {
  readonly clips: readonly Clip[];
}

function runsOf(sequence: SequenceTimeline, track: Track): Run[] {
  const clips = sequence.clips
    .filter((clip) => clip.trackId === track.id)
    .sort((a, b) => a.start - b.start);
  const runs: Clip[][] = [];
  for (const clip of clips) {
    const previous = runs[runs.length - 1];
    const joined =
      clip.transition !== undefined &&
      previous !== undefined &&
      outgoingClip(sequence, clip)?.id === previous[previous.length - 1]?.id;
    if (joined) {
      previous.push(clip);
    } else {
      runs.push([clip]);
    }
  }
  return runs.map((run) => ({ clips: run }));
}

/** Frames of handle a clip needs before its start and after its end within its run. */
function handles(run: Run, index: number): { pre: number; post: number } {
  const clip = run.clips[index];
  const next = run.clips[index + 1];
  const pre = index > 0 && clip?.transition !== undefined ? framesBeforeCut(clip.transition) : 0;
  const post =
    next?.transition === undefined
      ? 0
      : next.transition.duration - framesBeforeCut(next.transition);
  return { pre, post };
}

export function buildExportGraph(input: GraphInput): ExportGraph {
  const { sequence, settings } = input;
  const rate = sequence.sequence.frameRate;
  const fps = `${String(rate.num)}/${String(rate.den)}`;
  const fpsValue = rate.num / rate.den;
  const W = sequence.sequence.width;
  const H = sequence.sequence.height;
  const totalFrames = sequenceDuration(sequence);
  const totalSeconds = Math.max(1 / fpsValue, totalFrames / fpsValue);
  const args: string[] = [];
  const filters: string[] = [];
  const files: { path: string; content: string }[] = [];
  let inputs = 0;
  const addInput = (inputArgs: readonly string[]): number => {
    args.push(...inputArgs);
    return inputs++;
  };
  let labels = 0;
  const label = (prefix: string): string => `${prefix}${String(labels++)}`;
  const seconds = (frames: number): number => frames / fpsValue;

  const parts = input.parts ?? 'both';
  if (parts !== 'audio') {
    // --- picture ------------------------------------------------------------------------------
    const base = addInput([
      '-f',
      'lavfi',
      '-i',
      `color=c=black:s=${String(W)}x${String(H)}:r=${fps}:d=${num(totalSeconds)}`,
    ]);
    let composite = label('base');
    filters.push(`[${String(base)}:v]format=gbrap[${composite}]`);

    const hlgCube = `${input.lutDir}/hlg-to-rec709.cube`;
    let hlgWritten = false;
    const gradeCubes = new Map<string, string>();

    /** People kept in front: drawn over everything once all the tracks are composited. */
    const fronts: string[] = [];

    const videoTracks = sequence.tracks
      .filter((track) => track.kind === 'video' && !track.hidden)
      .sort((a, b) => a.index - b.index);
    for (const track of videoTracks) {
      for (const run of runsOf(sequence, track)) {
        let stream: string | null = null;
        let streamFrames = 0;
        for (const [index, clip] of run.clips.entries()) {
          const media = input.media.get(clip.mediaId);
          if (media === undefined) {
            continue;
          }
          const { pre, post } = handles(run, index);
          const length = pre + clip.duration + post;
          const clipStream = videoClip(clip, media, pre, length);
          if (stream === null) {
            stream = clipStream;
            streamFrames = length;
            continue;
          }
          // The transition into this clip, overlapping the previous clip's tail.
          const transition = clip.transition;
          if (transition === undefined) {
            continue;
          }
          const out = label('x');
          filters.push(
            `[${stream}][${clipStream}]xfade=transition=custom:duration=${num(seconds(transition.duration))}:offset=${num(seconds(streamFrames - transition.duration))}:expr='${transitionExpr(transition.kind)}'[${out}]`,
          );
          stream = out;
          streamFrames = streamFrames - transition.duration + length;
        }
        if (stream === null) {
          continue;
        }
        const first = run.clips[0];
        const startFrame = first === undefined ? 0 : first.start;
        const placed = label('at');
        filters.push(`[${stream}]setpts=PTS+${num(seconds(startFrame))}/TB[${placed}]`);
        const next = label('comp');
        filters.push(`[${composite}][${placed}]overlay=eof_action=pass:format=gbrp[${next}]`);
        composite = next;
      }
      // Text on this track, above its video (drawn by the app, so it matches the preview).
      for (const item of sequence.texts) {
        const list = input.texts?.get(item.id);
        if (item.trackId !== track.id || list === undefined) {
          continue;
        }
        const index = addInput(['-f', 'concat', '-safe', '0', '-i', list]);
        const text = label('txt');
        const skip = input.textOffsets?.get(item.id) ?? 0;
        filters.push(
          `[${String(index)}:v]fps=${fps}:round=down,trim=start_frame=${String(skip)}:end_frame=${String(skip + item.duration)},setpts=N/(${fps})/TB,format=gbrap,setpts=PTS+${num(seconds(item.start))}/TB[${text}]`,
        );
        const next = label('comp');
        filters.push(`[${composite}][${text}]overlay=eof_action=pass:format=gbrp[${next}]`);
        composite = next;
      }
    }

    for (const front of fronts) {
      const next = label('comp');
      filters.push(`[${composite}][${front}]overlay=eof_action=pass:format=gbrp[${next}]`);
      composite = next;
    }

    // To the output size (letterboxed if the shape differs) and Rec.709 4:2:0.
    const scaled =
      settings.width === W && settings.height === H
        ? ''
        : `scale=${String(settings.width)}:${String(settings.height)}:force_original_aspect_ratio=decrease,pad=${String(settings.width)}:${String(settings.height)}:(ow-iw)/2:(oh-ih)/2:color=black,`;
    filters.push(
      `[${composite}]trim=end_frame=${String(Math.max(1, totalFrames))},${scaled}scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[vout]`,
    );

    /** One clip as a full-frame transparent canvas stream of `length` frames. */
    function videoClip(clip: Clip, media: ExportMedia, pre: number, length: number): string {
      const video = media.info.video;
      const still = media.facts.still === true;
      const sourceRate = media.facts.rate;
      const startSeconds =
        framesToSeconds(clip.sourceIn, sourceRate) + playedFrames(clip.speed, -pre) / fpsValue;
      const spanSeconds =
        (playedFrames(clip.speed, clip.duration + (length - pre - clip.duration)) -
          playedFrames(clip.speed, -pre)) /
          fpsValue +
        0.5;
      const index = still
        ? addInput([
            '-loop',
            '1',
            '-framerate',
            fps,
            '-t',
            num(seconds(length) + 0.5),
            '-i',
            media.path,
          ])
        : addInput([
            '-ss',
            num(Math.max(0, startSeconds)),
            '-t',
            num(spanSeconds),
            '-i',
            media.path,
          ]);
      const chain: string[] = [`[${String(index)}:v]`];
      const steps: string[] = [];
      steps.push(speedFilter(clip, pre, length));
      // round=down: a sequence frame shows the source frame at or before it, as the preview does.
      steps.push(
        `fps=${fps}:round=down`,
        `trim=end_frame=${String(length)}`,
        `setpts=N/(${fps})/TB`,
      );
      // YUV → RGB with the source's matrix, in planar float (as for the preview's LUT parity).
      const hlg = video?.colorTransfer === 'arib-std-b67';
      steps.push(
        `scale=in_color_matrix=${video === null ? 'bt709' : sourceMatrix(video)}:in_range=tv`,
        'format=gbrapf32le',
      );
      if (hlg) {
        if (!hlgWritten) {
          files.push({ path: hlgCube, content: cubeFile(sampleLut(hlgToRec709)) });
          hlgWritten = true;
        }
        steps.push(`lut3d=file=${escapeFilterValue(hlgCube)}:interp=trilinear`);
      }
      if (clip.colour !== undefined && !isNeutral(clip.colour)) {
        const key = JSON.stringify(clip.colour);
        let cube = gradeCubes.get(key);
        if (cube === undefined) {
          cube = `${input.lutDir}/grade-${String(gradeCubes.size + 1)}.cube`;
          gradeCubes.set(key, cube);
          files.push({
            path: cube,
            content: cubeFile(compileLut(clip.colour, undefined, input.luts)),
          });
        }
        steps.push(`lut3d=file=${escapeFilterValue(cube)}:interp=trilinear`);
      }
      steps.push('format=gbrap');
      // Placed by the clip's transform (the same maths as the preview); overhang is cropped.
      const size = video === null ? { width: W, height: H } : displaySize(video);
      const rect = placement(size, { width: W, height: H }, clip.transform);
      steps.push(
        `scale=${String(Math.max(2, Math.round(rect.width)))}:${String(Math.max(2, Math.round(rect.height)))}`,
      );
      const blurIn = effectBlurSteps(clip.effects, pre, W);
      steps.push(...blurIn);
      const flash = effectFlash(clip.effects, pre);
      if (flash !== null) {
        steps.push(flash);
      }
      const opacity = clip.opacity ?? 1;
      if (opacity < 1) {
        steps.push(`colorchannelmixer=aa=${num(opacity)}`);
      }
      const picture = label('pic');
      filters.push(`${chain.join('')}${steps.join(',')}[${picture}]`);
      const canvas = label('cv');
      filters.push(
        `color=c=black@0:s=${String(W)}x${String(H)}:r=${fps}:d=${num(seconds(length))},format=gbrap[${canvas}]`,
      );
      const placedClip = label('clip');
      filters.push(
        `[${canvas}][${picture}]overlay=x=${num(rect.left)}:y=${num(rect.top)}:format=gbrp:eof_action=pass,trim=end_frame=${String(length)}${zoomEffects(clip.effects, pre, W, H, fps)},fps=${fps},setpts=N/(${fps})/TB[${placedClip}]`,
      );
      const person = clip.person;
      const maskVideo =
        person === undefined || still ? undefined : input.masks?.get(maskKey(clip.mediaId, person));
      if (person === undefined || maskVideo === undefined || isNeutralPerson(person)) {
        return placedClip;
      }
      // The person mask, through exactly the same seek, speed, trim, placement and zoom.
      const maskInput = addInput([
        '-ss',
        num(Math.max(0, startSeconds)),
        '-t',
        num(spanSeconds),
        '-i',
        maskVideo,
      ]);
      const maskPicture = label('mpic');
      filters.push(
        `[${String(maskInput)}:v]${speedFilter(clip, pre, length)},fps=${fps}:round=down,trim=end_frame=${String(length)},setpts=N/(${fps})/TB,format=gbrp,scale=${String(Math.max(2, Math.round(rect.width)))}:${String(Math.max(2, Math.round(rect.height)))}:flags=bilinear[${maskPicture}]`,
      );
      const maskCanvas = label('mcv');
      filters.push(
        `color=c=black:s=${String(W)}x${String(H)}:r=${fps}:d=${num(seconds(length))},format=gbrp[${maskCanvas}]`,
      );
      const uses = (person.fill === 'none' ? 0 : 1) + (person.front ? 1 : 0);
      const masks = Array.from({ length: uses }, () => label('mask'));
      filters.push(
        `[${maskCanvas}][${maskPicture}]overlay=x=${num(rect.left)}:y=${num(rect.top)}:format=gbrp:eof_action=pass,trim=end_frame=${String(length)}${zoomEffects(clip.effects, pre, W, H, fps)},fps=${fps},setpts=N/(${fps})/TB,format=gray${uses > 1 ? `,split=${String(uses)}` : ''}${masks.map((m) => `[${m}]`).join('')}`,
      );
      let result = placedClip;
      const [fillMask, frontMask] = person.fill === 'none' ? [undefined, masks[0]] : masks;
      if (person.fill !== 'none' && fillMask !== undefined) {
        // Silhouette: white, or see-through grey, where the person is.
        const colour =
          person.fill === 'white' ? 'white' : `0x${GREY_FILL.level.toString(16).repeat(3)}`;
        const alpha = (person.fill === 'white' ? 1 : GREY_FILL.alpha) * (clip.opacity ?? 1);
        const fillCanvas = label('fcv');
        filters.push(
          `color=c=${colour}:s=${String(W)}x${String(H)}:r=${fps}:d=${num(seconds(length))},format=gbrap[${fillCanvas}]`,
        );
        const fill = label('fill');
        filters.push(
          `[${fillCanvas}][${fillMask}]alphamerge,colorchannelmixer=aa=${num(alpha)}[${fill}]`,
        );
        const filled = label('clip');
        filters.push(
          `[${result}][${fill}]overlay=format=gbrp:eof_action=pass,trim=end_frame=${String(length)}[${filled}]`,
        );
        result = filled;
      }
      if (person.front && frontMask !== undefined) {
        // The person again, cut out, over whatever is above this track (only the clip's own frames).
        const kept = label('clip');
        const copy = label('fsrc');
        filters.push(`[${result}]split[${kept}][${copy}]`);
        const front = label('front');
        filters.push(
          `[${copy}][${frontMask}]alphamerge,colorchannelmixer=aa=${num(clip.opacity ?? 1)},trim=start_frame=${String(pre)}:end_frame=${String(pre + clip.duration)},setpts=PTS-STARTPTS+${num(seconds(clip.start))}/TB[${front}]`,
        );
        fronts.push(front);
        result = kept;
      }
      return result;
    }

    /** Speed: constant → scaled timestamps; a ramp → the inverse of its played-frames curve. */
    function speedFilter(clip: Clip, pre: number, length: number): string {
      const speed = clip.speed;
      if (speed === undefined) {
        return 'setpts=PTS-STARTPTS';
      }
      const [first] = speed.keys;
      if (speed.keys.length === 1 && first !== undefined) {
        return `setpts=(PTS-STARTPTS)/${num(first.speed)}`;
      }
      // Breakpoints (source seconds → output seconds), joined linearly.
      const origin = playedFrames(speed, -pre);
      const step = Math.max(1, Math.ceil(length / 48));
      const points: { source: number; out: number }[] = [];
      for (let frame = 0; frame <= length + step; frame += step) {
        points.push({
          source: (playedFrames(speed, frame - pre) - origin) / fpsValue,
          out: frame / fpsValue,
        });
      }
      let expr = num(points[points.length - 1]?.out ?? 0);
      for (let i = points.length - 2; i >= 0; i--) {
        const a = points[i];
        const b = points[i + 1];
        if (a === undefined || b === undefined || b.source <= a.source) {
          continue;
        }
        const slope = (b.out - a.out) / (b.source - a.source);
        expr = `if(lt(T,${num(b.source)}),${num(a.out)}+(T-${num(a.source)})*${num(slope)},${expr})`;
      }
      return `setpts='(${expr})/TB'`;
    }
  }
  if (parts !== 'video') {
    // --- sound --------------------------------------------------------------------------------
    const audioStreams: { label: string; ducking: number; trackId: string }[] = [];
    const audioTracks = sequence.tracks.filter((track) => track.kind === 'audio' && !track.muted);
    for (const track of audioTracks) {
      for (const run of runsOf(sequence, track)) {
        let stream: string | null = null;
        let ducking = 0;
        for (const [index, clip] of run.clips.entries()) {
          const media = input.media.get(clip.mediaId);
          if (media === undefined || media.info.audio === null) {
            continue;
          }
          const { pre, post } = handles(run, index);
          const length = pre + clip.duration + post;
          ducking = Math.max(ducking, clip.audio?.duckDb ?? 0);
          const clipStream = audioClip(clip, media, pre, length);
          if (stream === null) {
            stream = clipStream;
            continue;
          }
          if (clip.transition === undefined) {
            continue;
          }
          const out = label('ax');
          filters.push(
            `[${stream}][${clipStream}]acrossfade=d=${num(seconds(clip.transition.duration))}:c1=qsin:c2=qsin[${out}]`,
          );
          stream = out;
        }
        if (stream === null) {
          continue;
        }
        const first = run.clips[0];
        const delayed = label('ad');
        const delayMs = Math.round(seconds(first?.start ?? 0) * 1000);
        filters.push(`[${stream}]adelay=delays=${String(delayMs)}:all=1[${delayed}]`);
        audioStreams.push({ label: delayed, ducking, trackId: track.id });
      }
    }

    function audioClip(clip: Clip, media: ExportMedia, pre: number, length: number): string {
      const sourceRate = media.facts.rate;
      const startSeconds =
        framesToSeconds(clip.sourceIn, sourceRate) + playedFrames(clip.speed, -pre) / fpsValue;
      const spanSeconds =
        (playedFrames(clip.speed, length - pre) - playedFrames(clip.speed, -pre)) / fpsValue + 0.5;
      // Noise reduction: the cleaned copy is the input (the same file the preview plays).
      const source = clip.audio?.denoise === true ? (media.denoisedPath ?? media.path) : media.path;
      const index = addInput([
        '-ss',
        num(Math.max(0, startSeconds)),
        '-t',
        num(spanSeconds),
        '-i',
        source,
      ]);
      const steps = ['asetpts=PTS-STARTPTS'];
      const averageSpeed =
        clip.speed === undefined ? 1 : playedFrames(clip.speed, clip.duration) / clip.duration;
      steps.push(...atempo(averageSpeed));
      steps.push(
        `aresample=${String(settings.sampleRate)}`,
        'aformat=channel_layouts=stereo',
        `atrim=end=${num(seconds(length))}`,
        'asetpts=PTS-STARTPTS',
      );
      const audio = clip.audio;
      if (audio !== undefined) {
        steps.push(`volume=volume='${gainExpr(audio, pre, clip.duration)}':eval=frame`);
        if (audio.eq.low !== 0) {
          steps.push(`lowshelf=f=120:g=${num(audio.eq.low)}`);
        }
        if (audio.eq.mid !== 0) {
          steps.push(`equalizer=f=1000:t=q:w=0.9:g=${num(audio.eq.mid)}`);
        }
        if (audio.eq.high !== 0) {
          steps.push(`highshelf=f=8000:g=${num(audio.eq.high)}`);
        }
      }
      const out = label('a');
      filters.push(`[${String(index)}:a]${steps.join(',')}[${out}]`);
      return out;
    }

    /** Clip level over time: gain + level keyframes (dB), with equal-power fades. */
    function gainExpr(audio: AudioParams, pre: number, duration: number): string {
      const frame = `(t*${num(fpsValue)}-${String(pre)})`;
      let keys = '0';
      const sorted = [...audio.keys].sort((a, b) => a.frame - b.frame);
      const last = sorted[sorted.length - 1];
      if (last !== undefined) {
        keys = num(last.gainDb);
        for (let i = sorted.length - 2; i >= 0; i--) {
          const a = sorted[i];
          const b = sorted[i + 1];
          if (a === undefined || b === undefined) {
            continue;
          }
          keys = `if(lt(${frame},${String(b.frame)}),${num(a.gainDb)}+(${frame}-${String(a.frame)})*${num((b.gainDb - a.gainDb) / (b.frame - a.frame))},${keys})`;
        }
        const firstKey = sorted[0];
        if (firstKey !== undefined) {
          keys = `if(lt(${frame},${String(firstKey.frame)}),${num(firstKey.gainDb)},${keys})`;
        }
      }
      const level = `pow(10,(${num(audio.gainDb)}+${keys})/20)`;
      const fadeIn =
        audio.fadeIn > 0
          ? `if(lt(${frame},${String(audio.fadeIn)}),sin(max(0,(${frame}+0.5)/${String(audio.fadeIn)})*PI/2),1)`
          : '1';
      const fadeOut =
        audio.fadeOut > 0
          ? `if(lte(${String(duration)}-${frame},${String(audio.fadeOut)}),sin(max(0,(${String(duration)}-${frame}-0.5)/${String(audio.fadeOut)})*PI/2),1)`
          : '1';
      return `${level}*${fadeIn}*${fadeOut}`;
    }

    // Mix: ducking tracks are compressed by the rest; then everything is summed (no normalising).
    let mixed: string;
    if (audioStreams.length === 0) {
      const silence = addInput([
        '-f',
        'lavfi',
        '-i',
        `anullsrc=r=${String(settings.sampleRate)}:cl=stereo`,
      ]);
      mixed = `${String(silence)}:a`;
    } else {
      const ducked = audioStreams.filter((stream) => stream.ducking > 0);
      const others = audioStreams.filter((stream) => stream.ducking === 0);
      let parts: string[];
      if (ducked.length > 0 && others.length > 0) {
        const [forMix, forKey] = [label('omx'), label('omk')];
        filters.push(
          `${others.map((s) => `[${s.label}]`).join('')}amix=inputs=${String(others.length)}:normalize=0:duration=longest,asplit=2[${forMix}][${forKey}]`,
        );
        parts = [forMix];
        const duckMix = label('dm');
        const depth = Math.max(...ducked.map((stream) => stream.ducking));
        // Lowers the ducked tracks by about `depth` dB under typical speech (−20 dBFS).
        const ratio = 1 / Math.max(0.05, 1 - depth / 25);
        filters.push(
          `${ducked.map((s) => `[${s.label}]`).join('')}amix=inputs=${String(ducked.length)}:normalize=0:duration=longest[${duckMix}]`,
        );
        const duckedOut = label('do');
        filters.push(
          `[${duckMix}][${forKey}]sidechaincompress=threshold=0.0056:ratio=${num(Math.min(20, ratio))}:attack=20:release=250[${duckedOut}]`,
        );
        parts.push(duckedOut);
      } else {
        parts = audioStreams.map((stream) => stream.label);
      }
      const out = label('mix');
      filters.push(
        `${parts.map((part) => `[${part}]`).join('')}amix=inputs=${String(parts.length)}:normalize=0:duration=longest[${out}]`,
      );
      mixed = out;
    }
    filters.push(
      `[${mixed}]apad=whole_dur=${num(totalSeconds)},atrim=end=${num(totalSeconds)},aresample=${String(settings.sampleRate)}[aout]`,
    );
  }
  const videoOut =
    parts === 'audio'
      ? ['-vn']
      : [
          '-map',
          '[vout]',
          '-r',
          fps,
          ...videoEncoder(settings, input.encoder),
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-colorspace',
          'bt709',
          '-color_range',
          'tv',
        ];
  const audioOut =
    parts === 'video'
      ? ['-an']
      : [
          '-map',
          '[aout]',
          '-c:a',
          'aac',
          '-b:a',
          `${String(settings.audioKbps)}k`,
          '-ar',
          String(settings.sampleRate),
        ];
  args.push(
    '-filter_complex',
    filters.join(';'),
    ...videoOut,
    ...audioOut,
    '-movflags',
    '+faststart',
    '-f',
    parts === 'both' ? settings.container : 'mp4',
    '-y',
    input.output,
  );
  return { args, files, durationSeconds: totalSeconds };
}

/**
 * The YUV matrix a source was encoded with: its tag, or — for untagged files — what players
 * assume (BT.601 below 720 lines, BT.709 for HD), so export decodes colours as the preview does.
 */
export function sourceMatrix(video: {
  readonly colorSpace: string | null;
  readonly height: number;
  readonly width: number;
}): string {
  switch (video.colorSpace) {
    case 'bt709':
      return 'bt709';
    case 'bt2020nc':
    case 'bt2020c':
      return 'bt2020';
    case 'smpte170m':
    case 'bt470bg':
      return 'bt601';
    case null:
    default:
      return Math.min(video.width, video.height) >= 720 ? 'bt709' : 'bt601';
  }
}

function videoEncoder(settings: ExportSettings, encoder: 'hardware' | 'software'): string[] {
  const bitrate = `${num(settings.videoMbps)}M`;
  const max = `${num(settings.videoMbps * 1.5)}M`;
  const buffer = `${num(settings.videoMbps * 2)}M`;
  const hevc = settings.videoCodec === 'hevc';
  const codec =
    encoder === 'hardware'
      ? hevc
        ? 'hevc_videotoolbox'
        : 'h264_videotoolbox'
      : hevc
        ? 'libx265'
        : 'libx264';
  return [
    '-c:v',
    codec,
    '-b:v',
    bitrate,
    ...(encoder === 'software' ? ['-maxrate', max, '-bufsize', buffer, '-preset', 'medium'] : []),
    ...(hevc ? ['-tag:v', 'hvc1'] : ['-profile:v', 'high']),
    '-pix_fmt',
    'yuv420p',
  ];
}

/** atempo only takes 0.5–100 per instance; chain it for slower speeds. */
function atempo(speed: number): string[] {
  if (Math.abs(speed - 1) < 1e-6) {
    return [];
  }
  const steps: string[] = [];
  let remaining = speed;
  while (remaining < 0.5) {
    steps.push('atempo=0.5');
    remaining /= 0.5;
  }
  steps.push(`atempo=${num(remaining)}`);
  return steps;
}

// --- transitions ------------------------------------------------------------------------------

/**
 * xfade custom expressions matching transition-mix.ts. In xfade, P runs 1 → 0, so p = 1 − P;
 * A is the outgoing frame, B the incoming; planes are G, B, R, alpha (gbrap), 0–255.
 */
export function transitionExpr(kind: TransitionKind): string {
  const p = '(1-P)';
  const wash = (colour: string, amount: string): string =>
    `if(eq(PLANE,3),if(lt(${p},0.5),A,B),if(lt(${p},0.5),A,B)*(1-${amount})+${colour}*${amount})`;
  switch (kind) {
    case 'dissolve':
    case 'crossfade':
      return `A*P+B*(1-P)`;
    case 'dipBlack':
      return wash('0', `if(lt(${p},0.5),2*${p},2*(1-${p}))`);
    case 'dipWhite':
      return wash('255', `if(lt(${p},0.5),2*${p},2*(1-${p}))`);
    case 'flash':
      return wash('255', `max(0,1-abs(${p}-0.5)*4)`);
    case 'zoom': {
      // Punch into A, cut, settle out of B; two fainter, larger copies trail the zoom.
      const t = `if(lt(${p},0.5),2*${p},2*(1-${p}))`;
      const sample = (side: 'a' | 'b', scale: string): string =>
        `if(eq(PLANE,0),${side}0(W/2+(X-W/2)/(${scale}),H/2+(Y-H/2)/(${scale})),if(eq(PLANE,1),${side}1(W/2+(X-W/2)/(${scale}),H/2+(Y-H/2)/(${scale})),if(eq(PLANE,2),${side}2(W/2+(X-W/2)/(${scale}),H/2+(Y-H/2)/(${scale})),${side}3(W/2+(X-W/2)/(${scale}),H/2+(Y-H/2)/(${scale})))))`;
      const s = `(1+0.6*${t}*${t})`;
      const side = (which: 'a' | 'b'): string => {
        const ghost = `0.3*${t}`;
        const c0 = sample(which, s);
        const c1 = `(${c0})*(1-${ghost})+(${sample(which, `${s}*(1+0.05*${t})`)})*${ghost}`;
        return `(${c1})*(1-${ghost})+(${sample(which, `${s}*(1+0.1*${t})`)})*${ghost}`;
      };
      return `if(lt(${p},0.5),${side('a')},${side('b')})`;
    }
    case 'blocks': {
      const block = `(floor(Y*${String(BLOCK_ROWS)}/H)*${String(BLOCK_COLUMNS)}+floor(X*${String(BLOCK_COLUMNS)}/W))`;
      const threshold = `((${block}+1)*${String(GOLDEN)}-floor((${block}+1)*${String(GOLDEN)}))`;
      return `if(lt(${threshold},${p}),B,A)`;
    }
  }
}

// --- effects ----------------------------------------------------------------------------------

/** Easing used by effects.ts: 1 − (1 − u)³. */
const easeOutExpr = (u: string): string => `(1-pow(1-${u},3))`;

/** Blur-in as a few constant-blur steps (gblur's strength can't change per frame). */
function effectBlurSteps(effects: readonly Effect[] | undefined, pre: number, W: number): string[] {
  const steps: string[] = [];
  for (const effect of effects ?? []) {
    if (effect.kind !== 'blurIn') {
      continue;
    }
    const parts = Math.min(6, effect.duration);
    for (let k = 0; k < parts; k++) {
      const from = effect.at + (effect.duration * k) / parts;
      const to = effect.at + (effect.duration * (k + 1)) / parts;
      const u = (from + to) / 2 / effect.duration - effect.at / effect.duration;
      const radius = 0.02 * effect.amount * (1 - (1 - Math.pow(1 - u, 3))) * W;
      if (radius > 0.3) {
        steps.push(
          `gblur=sigma=${num(radius)}:enable='between(n,${String(Math.round(pre + from))},${String(Math.round(pre + to) - 1)})'`,
        );
      }
    }
  }
  return steps;
}

/** Flash: a white wash fading out, over this picture only (its own alpha kept). */
function effectFlash(effects: readonly Effect[] | undefined, pre: number): string | null {
  const flashes = (effects ?? []).filter((effect) => effect.kind === 'flash');
  if (flashes.length === 0) {
    return null;
  }
  const amount = flashes
    .map((effect) => {
      const u = `((N-${String(pre + effect.at)}+0.5)/${String(effect.duration)})`;
      return `if(between(N,${String(pre + effect.at)},${String(pre + effect.at + effect.duration - 1)}),${num(effect.amount)}*(1-${easeOutExpr(u)}),0)`;
    })
    .reduce((a, b) => `max(${a},${b})`);
  const channel = (name: string): string => `${name}(X,Y)+(255-${name}(X,Y))*(${amount})`;
  return `geq=r='${channel('r')}':g='${channel('g')}':b='${channel('b')}':a='alpha(X,Y)'`;
}

/** Zoom punch and shake: zoom about the centre and shift, applied to the placed canvas. */
function zoomEffects(
  effects: readonly Effect[] | undefined,
  pre: number,
  W: number,
  H: number,
  fps: string,
): string {
  const moving = (effects ?? []).filter(
    (effect) => effect.kind === 'zoomPunch' || effect.kind === 'shake',
  );
  if (moving.length === 0) {
    return '';
  }
  const within = (effect: Effect): string =>
    `between(on,${String(pre + effect.at)},${String(pre + effect.at + effect.duration - 1)})`;
  const u = (effect: Effect): string =>
    `((on-${String(pre + effect.at)}+0.5)/${String(effect.duration)})`;
  const scale = moving
    .map((effect) =>
      effect.kind === 'zoomPunch'
        ? `if(${within(effect)},1+0.25*${num(effect.amount)}*(1-${easeOutExpr(u(effect))}),1)`
        : `if(${within(effect)},1+0.06*${num(effect.amount)},1)`,
    )
    .join('*');
  // The same jitter as effects.ts: by frame from the effect's start, so it matches the preview.
  const wobble = (effect: Effect, channel: number): string => {
    const n = `floor(on-${String(pre + effect.at)})`;
    const v = `sin(${n}*12.9898+${String(channel)}*78.233)*43758.5453`;
    return `(2*(${v}-floor(${v}))-1)`;
  };
  const shift = (channel: number, size: number): string =>
    moving
      .filter((effect) => effect.kind === 'shake')
      .map(
        (effect) =>
          `if(${within(effect)},0.03*${num(effect.amount)}*(1-${u(effect)})*${wobble(effect, channel)}*${String(size)},0)`,
      )
      .join('+');
  const z = `(${scale})`;
  const shiftX = shift(1, W);
  const shiftY = shift(2, H);
  return `,zoompan=z='${z}':x='iw/2-iw/zoom/2-(${shiftX === '' ? '0' : shiftX})/zoom':y='ih/2-ih/zoom/2-(${shiftY === '' ? '0' : shiftY})/zoom':d=1:s=${String(W)}x${String(H)}:fps=${fps}`;
}
