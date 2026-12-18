/**
 * Media library operations: import, derived assets (thumbnails, filmstrips, waveforms, proxies),
 * missing-media detection and relinking. Source files are only ever read. Electron-free so it
 * can be tested in plain Node.
 */
import { modelSupports, whisperLanguage } from '../../shared/transcription';
import { BEAT_SAMPLE_RATE } from './beats';
import { energyEnvelope } from '../../shared/music-sections';
import type { Rational } from '../../shared/time';
import {
  correctWords,
  fixProblem,
  restoreWhisper,
  TranscriptSchema,
  transcriptNotes,
} from '../../shared/transcript';
import type { Transcript } from '../../shared/transcript';
import { transcribe } from '../transcription/transcribe-job';
import { shotNotes } from '../../shared/analysis/search';
import type { FootageNote } from '../../shared/analysis/search';
import { FootageAnalysisSchema } from '../../shared/analysis/shots';
import { replaceNotes } from '../search/footage-notes';
import type { FrameMeter } from './frame-meter';
import { analyseShots, shotSheetPath } from './shots-job';
import { makeMasks } from './mask-job';
import type { MaskBatch, MaskBatchResult } from './mask-bridge';
import { cubeFile, sampleLut } from '../../shared/colour/grade';
import { hlgToRec709 } from '../../shared/colour/hlg';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

import { appError } from '../../shared/errors';
import type { ImportReport } from '../../shared/jobs';
import type { MediaAsset } from '../../shared/media-urls';
import type {
  DerivedKind,
  LibrarySnapshot,
  MediaRecord,
  MediaRole,
} from '../../shared/model/media';
import { displaySize, isStill } from '../../shared/model/media';
import { err, ok } from '../../shared/result';
import type { Result } from '../../shared/result';
import { StyleProfileSchema } from '../../shared/model/style-profile';
import type { LookStats } from '../../shared/colour/look-match';
import type { StyleProfile } from '../../shared/model/style-profile';
import type { Rhythm } from '../../shared/model/rhythm';
import type { AppSettings } from '../../shared/settings';
import { transaction } from '../db/sqlite';
import { runFfmpeg, runFfmpegToStream } from '../ffmpeg/run';
import type { JobContext, JobQueue } from '../jobs/job-queue';
import type { ProjectService } from '../project/project-service';
import {
  automaticKinds,
  DERIVED_FILES,
  filmstripArgs,
  proxyArgs,
  thumbnailArgs,
  WaveformBuilder,
  waveformArgs,
  denoiseArgs,
} from './derive';
import {
  findMediaIdByHash,
  findMediaIdByPath,
  getDerived,
  getMediaRecord,
  getRhythm,
  getStyleProfile,
  insertMedia,
  listCollections,
  listDerived,
  listMediaItems,
  listMediaRecords,
  relinkMedia,
  setDerived,
  setMediaStatus,
  setRhythm,
  setStyleProfile,
} from './media-repository';
import {
  AUDIO_KEYS,
  audioAnalysisArgs,
  buildProfile,
  contactSheetArgs,
  lookArgs,
  MetadataParser,
  summariseLook,
  VIDEO_KEYS,
  videoAnalysisArgs,
} from './analyse';
import type { FrameRecord } from './analyse';
import { beatDecodeArgs } from './beat-args';
import type { BeatAnalysis } from './beats';
import { normaliseProbe, runFfprobe } from './probe';
import { fingerprint, scanPaths } from './scan';

/** Derived results other than a style profile carry no extra data. */
function noProfile(result: Result<void>): Result<null> {
  return result.ok ? ok(null) : result;
}

/** Music (sound-only media) and references get their beats measured automatically. */
function measuresRhythm(record: MediaRecord): boolean {
  return record.info.audio !== null && (record.kind === 'audio' || record.role === 'reference');
}

export interface MediaTools {
  readonly ffmpeg: string;
  readonly ffprobe: string;
}

export interface MediaServiceDeps {
  readonly projects: ProjectService;
  readonly jobs: JobQueue;
  readonly tools: () => Promise<Result<MediaTools>>;
  readonly settings: () => AppSettings;
  readonly onLibraryChanged: () => void;
  readonly onImportFinished: (report: ImportReport) => void;
  /** The beat tracker (a worker thread in the app; called directly in tests). */
  readonly analyseBeats: (samples: Float32Array) => Promise<BeatAnalysis>;
  /** The person-mask worker (in the app window). */
  readonly segmentFrames: (batch: MaskBatch) => Promise<Result<MaskBatchResult>>;
  /** Footage frame measurements (a worker thread in the app; direct in tests). */
  readonly frameMeter: () => FrameMeter;
  /** whisper-cli and the speech model, when both are ready. */
  readonly transcriber: () => Promise<Result<{ whisper: string; model: string; modelId: string }>>;
  /** Names, places and slang to help Whisper (an app setting). */
  readonly vocabulary: () => string;
}

const PROBE_CONCURRENCY = 4;
const LIBRARY_NOTIFY_MS = 250;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff',
  '.jpg': 'image/jpeg',
  '.bin': 'application/octet-stream',
};

export interface ResolvedAsset {
  readonly path: string;
  readonly contentType: string;
}

/** Runs `worker` over `items` with at most `limit` in flight. */
async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      const item = items[index];
      if (item !== undefined) {
        await worker(item, index);
      }
    }
  });
  await Promise.all(lanes);
}

/** Temp name keeps the real extension so FFmpeg can infer the output format. */
function partialPath(path: string): string {
  const extension = extname(path);
  return `${path.slice(0, path.length - extension.length)}.partial${extension}`;
}

/** Writes the HLG → Rec.709 LUT into `<project>/cache/luts/` (once) and returns its path. */
function writeHlgCube(cacheDir: string): string {
  const path = join(cacheDir, 'luts', 'hlg-to-rec709.cube');
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, cubeFile(sampleLut(hlgToRec709)));
  }
  return path;
}

/** Search notes from a finished transcript file (none if it can't be read). */
function notesFromTranscript(path: string, rate: Rational): FootageNote[] {
  try {
    const parsed = TranscriptSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
    return parsed.success ? transcriptNotes(parsed.data, rate) : [];
  } catch {
    return [];
  }
}

/** Search notes from a finished analysis file (none if it can't be read). */
function notesFromAnalysis(path: string): FootageNote[] {
  try {
    const parsed = FootageAnalysisSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
    return parsed.success ? shotNotes(parsed.data) : [];
  } catch {
    return [];
  }
}

export class MediaService {
  private notifyTimer: NodeJS.Timeout | null = null;
  private activeDir: string | null = null;

  constructor(private readonly deps: MediaServiceDeps) {}

  library(): LibrarySnapshot {
    const target = this.deps.projects.currentTarget();
    if (target === null) {
      return { media: [], collections: [] };
    }
    return { media: listMediaItems(target.db), collections: listCollections(target.db) };
  }

  /** Call whenever the open project may have changed (open, close, edit). */
  async onProjectChanged(): Promise<void> {
    const dir = this.deps.projects.currentDir();
    if (dir !== this.activeDir) {
      this.deps.jobs.cancelAll();
      this.activeDir = dir;
      if (dir !== null) {
        await this.checkMissing();
      }
    }
    this.reconcile();
    this.deps.onLibraryChanged();
  }

  // --- import ------------------------------------------------------------------------------

  startImport(paths: readonly string[], role: MediaRole = 'footage'): Result<string> {
    const dir = this.deps.projects.currentDir();
    if (dir === null) {
      return err(appError('VALIDATION', 'Open a project before importing media'));
    }
    const count = paths.length;
    const jobId = this.deps.jobs.enqueue({
      kind: 'import',
      label: `Importing ${role === 'reference' ? 'reference ' : ''}${
        count === 1 ? basename(paths[0] ?? '') : `${String(count)} items`
      }`,
      run: (context) => this.runImport(dir, paths, role, context),
    });
    return ok(jobId);
  }

  private async runImport(
    dir: string,
    paths: readonly string[],
    role: MediaRole,
    context: JobContext,
  ): Promise<Result<ImportReport>> {
    const tools = await this.deps.tools();
    if (!tools.ok) {
      return tools;
    }
    const scan = await scanPaths(paths, context.signal);
    const duplicates: string[] = [];
    const failed: { path: string; error: string }[] = [];
    let imported = 0;
    let processed = 0;

    await forEachLimited(scan.files, PROBE_CONCURRENCY, async (file) => {
      if (context.signal.aborted || this.deps.projects.targetFor(dir) === null) {
        return;
      }
      const outcome = await this.importOne(dir, file, role, tools.value);
      if (outcome === 'imported') {
        imported += 1;
      } else if (outcome === 'duplicate') {
        duplicates.push(file);
      } else {
        failed.push({ path: file, error: outcome.message });
      }
      processed += 1;
      context.progress(processed / scan.files.length);
    });

    const report: ImportReport = { imported, duplicates, unsupported: scan.unsupported, failed };
    this.deps.onImportFinished(report);
    return context.signal.aborted ? err(appError('CANCELLED', 'Import cancelled')) : ok(report);
  }

  private async importOne(
    dir: string,
    file: string,
    role: MediaRole,
    tools: MediaTools,
  ): Promise<'imported' | 'duplicate' | { message: string }> {
    try {
      const before = this.deps.projects.targetFor(dir);
      if (before === null) {
        return { message: 'Project closed' };
      }
      if (findMediaIdByPath(before.db, file) !== undefined) {
        return 'duplicate';
      }
      const print = await fingerprint(file);
      const raw = await runFfprobe(tools.ffprobe, file);
      if (!raw.ok) {
        return { message: raw.error.message };
      }
      const probe = normaliseProbe(raw.value);
      if (!probe.ok) {
        return { message: probe.error.message };
      }
      const fileStat = await stat(file);
      const target = this.deps.projects.targetFor(dir);
      if (target === null) {
        return { message: 'Project closed' };
      }
      // Re-check after the awaits: another lane may have imported an identical file meanwhile.
      // No await may come between this check and the insert below.
      if (
        findMediaIdByPath(target.db, file) !== undefined ||
        findMediaIdByHash(target.db, print.hash, print.size) !== undefined
      ) {
        return 'duplicate';
      }
      const record: MediaRecord = {
        id: randomUUID(),
        path: file,
        fileName: basename(file),
        sizeBytes: print.size,
        mtimeMs: print.mtimeMs,
        contentHash: print.hash,
        kind: probe.value.kind,
        status: 'online',
        info: probe.value.info,
        probeJson: JSON.stringify(raw.value),
        recordedAt: probe.value.recordedAt ?? fileStat.birthtime.toISOString(),
        importedAt: new Date().toISOString(),
        favourite: false,
        language: 'auto',
        displayName: null,
        role,
      };
      const kinds = automaticKinds(
        record.info,
        probe.value.proxyRecommended,
        role,
        this.deps.settings().analyseOnImport,
      );
      transaction(target.db, () => {
        insertMedia(target.db, record);
        for (const kind of kinds) {
          setDerived(target.db, record.id, kind, 'pending', null, null);
        }
      });
      for (const kind of kinds) {
        this.enqueueDerived(dir, record.id, kind);
      }
      if (measuresRhythm(record)) {
        this.enqueueRhythm(dir, record.id);
      }
      this.notifyLibrary();
      return 'imported';
    } catch (caught) {
      return { message: caught instanceof Error ? caught.message : 'Unknown error' };
    }
  }

  // --- derived assets ----------------------------------------------------------------------

  createProxies(mediaIds: readonly string[]): Result<void> {
    return this.queueKinds(mediaIds, () => ['proxy']);
  }

  /** Makes noise-reduced copies of the sound (for clips set to reduce noise). */
  createDenoised(mediaIds: readonly string[]): Result<void> {
    const target = this.deps.projects.currentTarget();
    return this.queueKinds(mediaIds, (record) => {
      const existing = target === null ? undefined : getDerived(target.db, record.id, 'denoised');
      return record.info.audio === null ||
        existing?.status === 'ready' ||
        existing?.status === 'pending'
        ? []
        : ['denoised'];
    });
  }

  /** A clip's transcript and a name for exporting it. */
  transcript(mediaId: string): Result<{ transcript: Transcript; name: string }> {
    const target = this.deps.projects.currentTarget();
    const record = target === null ? undefined : getMediaRecord(target.db, mediaId);
    const row = target === null ? undefined : getDerived(target.db, mediaId, 'transcript');
    if (target === null || record === undefined || row?.status !== 'ready' || row.file === null) {
      return err(appError('NOT_FOUND', 'This clip hasn’t been transcribed'));
    }
    try {
      const parsed = TranscriptSchema.safeParse(
        JSON.parse(readFileSync(join(target.dir, row.file), 'utf8')),
      );
      return parsed.success
        ? ok({ transcript: parsed.data, name: basename(record.fileName, extname(record.fileName)) })
        : err(appError('INTERNAL', 'The transcript is unreadable — transcribe it again'));
    } catch {
      return err(appError('INTERNAL', 'The transcript is unreadable — transcribe it again'));
    }
  }

  /**
   * Saves a corrected sentence (words `start`…`start + count`), keeping timings sensible. Claude's
   * fixes (`by: 'ai'`) can't change words the user corrected by hand, and must match `before`.
   */
  correctTranscript(
    mediaId: string,
    start: number,
    count: number,
    text: string,
    by: 'hand' | 'ai' = 'hand',
    before?: string,
  ): Result<null> {
    return this.changeTranscript(mediaId, (transcript) => {
      if (by === 'ai') {
        const problem = fixProblem(transcript, start, count, before ?? '');
        if (problem !== null) {
          return err(appError('VALIDATION', problem));
        }
      }
      const corrected = correctWords(transcript, start, count, text, by);
      return corrected === null
        ? err(appError('VALIDATION', 'That part of the transcript has changed — try again'))
        : ok(corrected);
    });
  }

  /** Puts a sentence back to Whisper's own words. */
  restoreWhisperText(mediaId: string, start: number, count: number): Result<null> {
    return this.changeTranscript(mediaId, (transcript) => {
      const restored = restoreWhisper(transcript, start, count);
      return restored === null
        ? err(appError('VALIDATION', 'There’s no earlier version of that sentence'))
        : ok(restored);
    });
  }

  /** Whether a Claude fix to these words can be checked and applied right now. */
  checkTranscriptFix(mediaId: string, start: number, count: number, before: string): Result<null> {
    const current = this.transcript(mediaId);
    if (!current.ok) {
      return current;
    }
    const problem = fixProblem(current.value.transcript, start, count, before);
    return problem === null ? ok(null) : err(appError('VALIDATION', problem));
  }

  /** Changes a clip's transcript, saves it whole, re-indexes search and bumps its version. */
  private changeTranscript(
    mediaId: string,
    change: (transcript: Transcript) => Result<Transcript>,
  ): Result<null> {
    const target = this.deps.projects.currentTarget();
    const record = target === null ? undefined : getMediaRecord(target.db, mediaId);
    const row = target === null ? undefined : getDerived(target.db, mediaId, 'transcript');
    const current = this.transcript(mediaId);
    if (
      target === null ||
      record === undefined ||
      row === undefined ||
      row.file === null ||
      !current.ok
    ) {
      return current.ok ? err(appError('NOT_FOUND', 'This clip hasn’t been transcribed')) : current;
    }
    const changed = change(current.value.transcript);
    if (!changed.ok) {
      return changed;
    }
    const path = join(target.dir, row.file);
    const partial = partialPath(path);
    writeFileSync(partial, JSON.stringify(changed.value));
    renameSync(partial, path);
    const file = row.file;
    transaction(target.db, () => {
      replaceNotes(
        target.db,
        mediaId,
        'transcript',
        transcriptNotes(changed.value, this.viewerRate(record)),
      );
      setDerived(target.db, mediaId, 'transcript', 'ready', file, null); // new version: panels reload
    });
    this.notifyLibrary();
    return ok(null);
  }

  /** Transcribes speech (again, if done before — corrections are replaced). */
  transcribe(mediaIds: readonly string[]): Result<void> {
    const target = this.deps.projects.currentTarget();
    return this.queueKinds(mediaIds, (record) =>
      record.info.audio === null ||
      (target !== null && getDerived(target.db, record.id, 'transcript')?.status === 'pending')
        ? []
        : ['transcript'],
    );
  }

  /** Analyses footage into shots with scores (again, if done before: regenerable). */
  analyseShots(mediaIds: readonly string[]): Result<void> {
    const target = this.deps.projects.currentTarget();
    return this.queueKinds(mediaIds, (record) =>
      record.info.video === null ||
      isStill(record.info) ||
      (target !== null && getDerived(target.db, record.id, 'shots')?.status === 'pending')
        ? []
        : ['shots'],
    );
  }

  /** Makes person masks and pose (again, if they exist: regenerable). */
  createMasks(mediaIds: readonly string[]): Result<void> {
    const target = this.deps.projects.currentTarget();
    return this.queueKinds(mediaIds, (record) =>
      record.info.video === null ||
      isStill(record.info) ||
      (target !== null && getDerived(target.db, record.id, 'mask')?.status === 'pending')
        ? []
        : ['mask'],
    );
  }

  regenerate(mediaIds: readonly string[]): Result<void> {
    const queued = this.queueKinds(mediaIds, (record) =>
      automaticKinds(record.info, false, record.role),
    );
    const target = this.deps.projects.currentTarget();
    if (queued.ok && target !== null) {
      for (const id of mediaIds) {
        const record = getMediaRecord(target.db, id);
        if (record !== undefined && measuresRhythm(record)) {
          this.enqueueRhythm(target.dir, id);
        }
      }
    }
    return queued;
  }

  /** Measures tempo and beats for items with sound (on request, e.g. a clip with music in it). */
  detectBeats(mediaIds: readonly string[]): Result<void> {
    const target = this.deps.projects.currentTarget();
    if (target === null) {
      return err(appError('VALIDATION', 'No project is open'));
    }
    for (const id of mediaIds) {
      const record = getMediaRecord(target.db, id);
      if (record !== undefined && record.info.audio !== null) {
        this.enqueueRhythm(target.dir, id);
      }
    }
    return ok(undefined);
  }

  rhythm(mediaId: string): Rhythm | null {
    const target = this.deps.projects.currentTarget();
    return target === null ? null : (getRhythm(target.db, mediaId) ?? null);
  }

  private enqueueRhythm(dir: string, mediaId: string): void {
    const target = this.deps.projects.targetFor(dir);
    const name = target === null ? '' : (getMediaRecord(target.db, mediaId)?.fileName ?? '');
    this.deps.jobs.enqueue({
      kind: 'rhythm',
      key: `rhythm:${dir}:${mediaId}`,
      label: `Detecting beats · ${name}`,
      run: (context) => this.runRhythm(dir, mediaId, context),
    });
  }

  /** Decodes mono PCM for the beat tracker, runs it, and stores the tempo and beat grid. */
  private async runRhythm(
    dir: string,
    mediaId: string,
    context: JobContext,
  ): Promise<Result<void>> {
    const tools = await this.deps.tools();
    if (!tools.ok) {
      return tools;
    }
    const before = this.deps.projects.targetFor(dir);
    const record = before === null ? undefined : getMediaRecord(before.db, mediaId);
    if (record === undefined) {
      return err(appError('CANCELLED', 'Media or project no longer open'));
    }
    const chunks: Buffer[] = [];
    const decoded = await runFfmpegToStream(
      tools.value.ffmpeg,
      beatDecodeArgs(record.path),
      'Beat detection',
      context.signal,
      (chunk) => {
        chunks.push(chunk);
      },
    );
    if (!decoded.ok) {
      return decoded;
    }
    context.progress(0.5);
    const bytes = Buffer.concat(chunks);
    const usable = bytes.byteLength - (bytes.byteLength % 4);
    const samples = new Float32Array(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + usable),
    );
    const analysis = await this.deps.analyseBeats(samples);
    const target = this.deps.projects.targetFor(dir);
    if (target === null || getMediaRecord(target.db, mediaId) === undefined) {
      return err(appError('CANCELLED', 'Media or project no longer open'));
    }
    setRhythm(target.db, mediaId, {
      version: 1,
      analysedAt: new Date().toISOString(),
      bpm: analysis.bpm,
      beatsUs: analysis.beats.map((seconds) => Math.round(seconds * 1_000_000)),
      confidence: Math.min(1, Math.max(0, analysis.confidence)),
      energyDb: energyEnvelope(samples, BEAT_SAMPLE_RATE),
    });
    this.notifyLibrary();
    return ok(undefined);
  }

  private queueKinds(
    mediaIds: readonly string[],
    kindsFor: (record: MediaRecord) => DerivedKind[],
  ): Result<void> {
    const target = this.deps.projects.currentTarget();
    if (target === null) {
      return err(appError('VALIDATION', 'No project is open'));
    }
    for (const id of mediaIds) {
      const record = getMediaRecord(target.db, id);
      if (record === undefined) {
        continue;
      }
      for (const kind of kindsFor(record)) {
        if (kind === 'proxy' && record.info.video === null) {
          continue;
        }
        setDerived(target.db, id, kind, 'pending', null, null);
        this.enqueueDerived(target.dir, id, kind);
      }
    }
    this.notifyLibrary();
    return ok(undefined);
  }

  /** Queues work for every derived asset still marked pending (e.g. after reopening a project). */
  reconcile(): void {
    const target = this.deps.projects.currentTarget();
    if (target === null) {
      return;
    }
    for (const row of listDerived(target.db)) {
      if (row.status === 'pending') {
        this.enqueueDerived(target.dir, row.media_id, row.kind);
      }
    }
  }

  private enqueueDerived(dir: string, mediaId: string, kind: DerivedKind): void {
    const record = this.deps.projects.targetFor(dir);
    const name = record === null ? '' : (getMediaRecord(record.db, mediaId)?.fileName ?? '');
    const labels: Readonly<Record<DerivedKind, string>> = {
      thumbnail: 'Thumbnail',
      filmstrip: 'Filmstrip',
      waveform: 'Waveform',
      proxy: 'Proxy',
      analysis: 'Analysing reference',
      denoised: 'Reducing noise',
      mask: 'Person masks',
      shots: 'Analysing shots',
      transcript: 'Transcribing',
    };
    this.deps.jobs.enqueue({
      kind,
      key: `${kind}:${dir}:${mediaId}`,
      label: `${labels[kind]} · ${name}`,
      run: (context) => this.runDerived(dir, mediaId, kind, context),
    });
  }

  private async runDerived(
    dir: string,
    mediaId: string,
    kind: DerivedKind,
    context: JobContext,
  ): Promise<Result<void>> {
    const tools = await this.deps.tools();
    if (!tools.ok) {
      return tools;
    }
    const target = this.deps.projects.targetFor(dir);
    const record = target === null ? undefined : getMediaRecord(target.db, mediaId);
    if (target === null || record === undefined) {
      return err(appError('CANCELLED', 'Media or project no longer open'));
    }
    if (record.status === 'missing') {
      setDerived(target.db, mediaId, kind, 'failed', null, 'Source file is missing');
      this.notifyLibrary();
      return err(appError('NOT_FOUND', `${record.fileName} is missing`));
    }

    const relative = DERIVED_FILES[kind](mediaId);
    const output = join(dir, relative);
    const partial = partialPath(output);
    mkdirSync(dirname(output), { recursive: true });

    const result = await this.produce(kind, record, partial, tools.value, context);

    const after = this.deps.projects.targetFor(dir);
    if (!result.ok) {
      rmSync(partial, { force: true });
      if (after !== null && result.error.code !== 'CANCELLED') {
        setDerived(after.db, mediaId, kind, 'failed', null, result.error.message);
        this.notifyLibrary();
      }
      return result;
    }
    if (after === null || getMediaRecord(after.db, mediaId) === undefined) {
      rmSync(partial, { force: true });
      return err(appError('CANCELLED', 'Media or project no longer open'));
    }
    renameSync(partial, output);
    const profile = result.value;
    // Shot analysis and transcripts feed footage search.
    const notes =
      kind === 'shots'
        ? notesFromAnalysis(output)
        : kind === 'transcript'
          ? notesFromTranscript(output, this.viewerRate(record))
          : null;
    transaction(after.db, () => {
      if (profile !== null) {
        setStyleProfile(after.db, mediaId, profile);
      }
      if (notes !== null) {
        replaceNotes(after.db, mediaId, kind === 'transcript' ? 'transcript' : 'shots', notes);
      }
      setDerived(after.db, mediaId, kind, 'ready', relative, null);
    });
    this.notifyLibrary();
    return ok(undefined);
  }

  private async produce(
    kind: DerivedKind,
    record: MediaRecord,
    output: string,
    tools: MediaTools,
    context: JobContext,
  ): Promise<Result<StyleProfile | null>> {
    const { durationUs } = record.info;
    const options = {
      signal: context.signal,
      durationUs,
      onProgress: (fraction: number) => {
        context.progress(fraction);
      },
    };
    switch (kind) {
      case 'thumbnail':
        return noProfile(
          await runFfmpeg(
            tools.ffmpeg,
            thumbnailArgs(record.path, output, durationUs),
            'Thumbnail',
            options,
          ),
        );
      case 'filmstrip':
        return noProfile(
          await runFfmpeg(
            tools.ffmpeg,
            filmstripArgs(record.path, output, durationUs),
            'Filmstrip',
            options,
          ),
        );
      case 'analysis':
        return this.analyse(record, output, tools, context);
      case 'proxy': {
        const video = record.info.video;
        if (video === null) {
          return err(appError('UNSUPPORTED', 'Audio files do not need proxies'));
        }
        const height = Math.min(
          this.deps.settings().proxyHeight,
          Math.max(video.width, video.height),
        );
        // HLG footage is converted to Rec.709 on the way (a LUT kept in the project cache).
        const hlgCube =
          video.colorTransfer === 'arib-std-b67' ? writeHlgCube(dirname(dirname(output))) : null;
        return noProfile(
          await runFfmpeg(
            tools.ffmpeg,
            proxyArgs(
              record.path,
              output,
              height,
              video.frameRate,
              video.variableFrameRate,
              hlgCube,
            ),
            'Proxy',
            options,
          ),
        );
      }
      case 'denoised':
        if (record.info.audio === null) {
          return err(appError('UNSUPPORTED', 'This media has no sound to clean up'));
        }
        return noProfile(
          await runFfmpeg(
            tools.ffmpeg,
            denoiseArgs(record.path, output),
            'Noise reduction',
            options,
          ),
        );
      case 'transcript': {
        if (record.info.audio === null) {
          return err(appError('UNSUPPORTED', 'This media has no sound to transcribe'));
        }
        const speech = await this.deps.transcriber();
        if (!speech.ok) {
          return speech;
        }
        if (!modelSupports(speech.value.modelId, record.language)) {
          return err(
            appError(
              'UNSUPPORTED',
              'The English-only speech model can’t transcribe Tagalog — choose a large-v3-turbo or small model in Settings',
            ),
          );
        }
        const transcript = await transcribe({
          ffmpeg: tools.ffmpeg,
          whisper: speech.value.whisper,
          model: speech.value.model,
          modelId: speech.value.modelId,
          source: record.path,
          speech: whisperLanguage(record.language, this.deps.vocabulary()),
          setting: record.language,
          workDir: join(dirname(dirname(output)), 'cache', 'transcribe', record.id),
          signal: context.signal,
          onProgress: options.onProgress,
        });
        if (!transcript.ok) {
          return transcript;
        }
        writeFileSync(output, JSON.stringify(transcript.value));
        return ok(null);
      }
      case 'shots': {
        const video = record.info.video;
        if (video === null || isStill(record.info)) {
          return err(appError('UNSUPPORTED', 'Only videos have shots to analyse'));
        }
        const analysed = await analyseShots({
          ffmpeg: tools.ffmpeg,
          path: record.path,
          video,
          durationUs,
          output,
          meter: this.deps.frameMeter(),
          signal: context.signal,
          onProgress: options.onProgress,
        });
        if (!analysed.ok) {
          return analysed;
        }
        // The key-frame sheet sits beside the analysis (same name, .jpg); written before the rename.
        const keyFrames = analysed.value.shots.map((shot) => shot.keyFrame);
        if (keyFrames.length > 0) {
          const sheet = await runFfmpeg(
            tools.ffmpeg,
            contactSheetArgs(record.path, shotSheetPath(output), keyFrames),
            'Shot sheet',
            options,
          );
          if (!sheet.ok) {
            return sheet;
          }
        }
        return ok(null);
      }
      case 'mask': {
        const video = record.info.video;
        if (video === null || isStill(record.info)) {
          return err(appError('UNSUPPORTED', 'Person masks need a video'));
        }
        return noProfile(
          await makeMasks({
            ffmpeg: tools.ffmpeg,
            path: record.path,
            video,
            durationUs,
            output,
            signal: context.signal,
            onProgress: options.onProgress,
            segment: this.deps.segmentFrames,
          }),
        );
      }
      case 'waveform': {
        const builder = new WaveformBuilder();
        const result = await runFfmpegToStream(
          tools.ffmpeg,
          waveformArgs(record.path),
          'Waveform',
          context.signal,
          (chunk) => {
            builder.push(chunk);
          },
        );
        if (result.ok) {
          writeFileSync(output, builder.finish());
        }
        return noProfile(result);
      }
    }
  }

  /**
   * Measures a reference: one video pass for cuts and colour, one audio pass for
   * silences and loudness, then a contact sheet of each shot's middle frame (the asset's file).
   */
  private async analyse(
    record: MediaRecord,
    output: string,
    tools: MediaTools,
    context: JobContext,
  ): Promise<Result<StyleProfile>> {
    const video = record.info.video;
    if (video === null) {
      return err(appError('UNSUPPORTED', 'Only video references can be analysed'));
    }
    const pictures = new MetadataParser(VIDEO_KEYS);
    const scanned = await runFfmpegToStream(
      tools.ffmpeg,
      videoAnalysisArgs(record.path),
      'Reference analysis',
      context.signal,
      (chunk) => {
        pictures.push(chunk);
      },
    );
    if (!scanned.ok) {
      return scanned;
    }
    context.progress(0.6);
    let audio: FrameRecord[] | null = null;
    if (record.info.audio !== null) {
      const sound = new MetadataParser(AUDIO_KEYS);
      const listened = await runFfmpegToStream(
        tools.ffmpeg,
        audioAnalysisArgs(record.path),
        'Reference sound analysis',
        context.signal,
        (chunk) => {
          sound.push(chunk);
        },
      );
      if (!listened.ok) {
        return listened;
      }
      audio = sound.finish();
    }
    context.progress(0.85);
    const size = displaySize(video);
    const parsed = StyleProfileSchema.safeParse(
      buildProfile({
        frameRate: video.frameRate,
        width: size.width,
        height: size.height,
        video: pictures.finish(),
        audio,
        analysedAt: new Date().toISOString(),
      }),
    );
    if (!parsed.success) {
      return err(appError('INTERNAL', 'The reference could not be measured (no frames decoded)'));
    }
    const profile = parsed.data;
    const sheet = await runFfmpeg(
      tools.ffmpeg,
      contactSheetArgs(
        record.path,
        output,
        profile.shots.map((shot) => shot.start + Math.floor(shot.duration / 2)),
      ),
      'Contact sheet',
      { signal: context.signal },
    );
    return sheet.ok ? ok(profile) : sheet;
  }

  // --- missing media and relinking -----------------------------------------------------------

  /** Re-checks every file; returns the updated library. Never modifies the files themselves. */
  async checkMissing(): Promise<LibrarySnapshot> {
    const target = this.deps.projects.currentTarget();
    if (target === null) {
      return this.library();
    }
    const records = listMediaRecords(target.db);
    const statuses = await Promise.all(
      records.map(async (record) => {
        try {
          const info = await stat(record.path);
          return info.isFile() && info.size === record.sizeBytes ? 'online' : 'missing';
        } catch {
          return 'missing';
        }
      }),
    );
    const current = this.deps.projects.targetFor(target.dir);
    if (current !== null) {
      transaction(current.db, () => {
        records.forEach((record, index) => {
          const status = statuses[index];
          if (status !== undefined && status !== record.status) {
            setMediaStatus(current.db, record.id, status);
          }
        });
      });
    }
    this.notifyLibrary();
    return this.library();
  }

  /**
   * Relinks a missing item to `candidate` only if it is the same file (same size and content
   * fingerprint), then looks for other missing items with the same file name next to it.
   */
  async relink(mediaId: string, candidate: string): Promise<Result<number>> {
    const target = this.deps.projects.currentTarget();
    const record = target === null ? undefined : getMediaRecord(target.db, mediaId);
    if (target === null || record === undefined) {
      return err(appError('NOT_FOUND', 'That media item no longer exists'));
    }
    const matches = async (item: MediaRecord, path: string): Promise<number | null> => {
      try {
        const print = await fingerprint(path);
        return print.hash === item.contentHash && print.size === item.sizeBytes
          ? print.mtimeMs
          : null;
      } catch {
        return null;
      }
    };

    const mtime = await matches(record, candidate);
    if (mtime === null) {
      return err(
        appError(
          'VALIDATION',
          `"${basename(candidate)}" isn't the same file as "${record.fileName}" (its size or content differs).`,
        ),
      );
    }
    const owner = findMediaIdByPath(target.db, candidate);
    if (owner !== undefined && owner !== mediaId) {
      return err(appError('VALIDATION', 'That file is already linked to another media item'));
    }
    relinkMedia(target.db, mediaId, candidate, mtime);
    let relinked = 1;

    const folder = dirname(candidate);
    for (const other of listMediaRecords(target.db)) {
      if (other.status !== 'missing') {
        continue;
      }
      const sibling = join(folder, other.fileName);
      const siblingMtime = await matches(other, sibling);
      if (siblingMtime !== null && findMediaIdByPath(target.db, sibling) === undefined) {
        relinkMedia(target.db, other.id, sibling, siblingMtime);
        relinked += 1;
      }
    }
    this.reconcileFailed(target.dir);
    this.notifyLibrary();
    return ok(relinked);
  }

  /** After relinking, retry derived assets that failed because the source was missing. */
  private reconcileFailed(dir: string): void {
    const target = this.deps.projects.targetFor(dir);
    if (target === null) {
      return;
    }
    for (const row of listDerived(target.db)) {
      if (row.status === 'failed' && row.error === 'Source file is missing') {
        setDerived(target.db, row.media_id, row.kind, 'pending', null, null);
      }
    }
    this.reconcile();
  }

  // --- serving assets ----------------------------------------------------------------------

  /** Maps an `ave-media:` request to a file inside the open project, or null. */
  /** The frame rate the Source viewer counts a media item's frames in. */
  private viewerRate(record: MediaRecord): Rational {
    return (
      record.info.video?.frameRate ??
      this.deps.projects.snapshot()?.settings.frameRate ?? { num: 30, den: 1 }
    );
  }

  resolveAsset(asset: MediaAsset, mediaId: string): ResolvedAsset | null {
    const target = this.deps.projects.currentTarget();
    if (target === null) {
      return null;
    }
    const record = getMediaRecord(target.db, mediaId);
    if (record === undefined) {
      return null;
    }
    let path: string;
    if (asset === 'source') {
      if (record.status !== 'online') {
        return null;
      }
      path = record.path;
    } else {
      const row = getDerived(target.db, mediaId, asset === 'shotsheet' ? 'shots' : asset);
      if (row?.status !== 'ready' || row.file === null) {
        return null;
      }
      path = join(target.dir, asset === 'shotsheet' ? shotSheetPath(row.file) : row.file);
      if (asset === 'shotsheet' && !existsSync(path)) {
        return null;
      }
    }
    return {
      path,
      contentType: CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
    };
  }

  /** Measures the average look of part of a clip (for look matching). Reads only. */
  async measureLook(
    mediaId: string,
    fromSeconds: number,
    durationSeconds: number,
  ): Promise<Result<LookStats>> {
    const tools = await this.deps.tools();
    if (!tools.ok) {
      return tools;
    }
    const target = this.deps.projects.currentTarget();
    const record = target === null ? undefined : getMediaRecord(target.db, mediaId);
    if (record?.status !== 'online' || record.info.video === null) {
      return err(appError('NOT_FOUND', 'That clip’s picture isn’t available to measure'));
    }
    const parser = new MetadataParser(VIDEO_KEYS);
    const measured = await runFfmpegToStream(
      tools.value.ffmpeg,
      lookArgs(record.path, fromSeconds, durationSeconds),
      'Measuring colour',
      new AbortController().signal,
      (chunk) => {
        parser.push(chunk);
      },
    );
    return measured.ok ? ok(summariseLook(parser.finish())) : measured;
  }

  /** A reference's measured style profile, once its analysis has finished. */
  styleProfile(mediaId: string): StyleProfile | null {
    const target = this.deps.projects.currentTarget();
    return target === null ? null : (getStyleProfile(target.db, mediaId) ?? null);
  }

  mediaPath(mediaId: string): string | null {
    const target = this.deps.projects.currentTarget();
    return target === null ? null : (getMediaRecord(target.db, mediaId)?.path ?? null);
  }

  private notifyLibrary(): void {
    if (this.notifyTimer !== null) {
      return;
    }
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.deps.onLibraryChanged();
    }, LIBRARY_NOTIFY_MS);
    this.notifyTimer.unref();
  }
}
