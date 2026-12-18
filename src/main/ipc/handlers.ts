import type { JobRequestService } from '../ai/job-requests';
import { generateCommand } from '../recipes/generate';
import { popupContextMenu } from '../context-menu';
import type { Result } from '../../shared/result';
import type { BridgeStatus } from '../../shared/ai/status';
import type { ProposalService } from '../ai/proposals';
import { transcriptSrt, transcriptText } from '../../shared/transcript';
import type { TranscriptionService } from '../transcription/transcription-service';
import { listNotes, searchNotes } from '../search/footage-notes';
import type { AiService } from '../ai/ai-service';
import type { ApiKeyStore } from '../ai/api-key-store';
import { clearExportCache } from '../export/export-cache';
import type { MaskBridge } from '../media/mask-bridge';
import { readFile, stat, writeFile } from 'node:fs/promises';

import { parseSrt } from '../../shared/text/srt';
import type { ExportService } from '../export/export-service';
import { getLut, importLut, listLuts } from '../colour/lut-store';
import { join } from 'node:path';

import { app, BrowserWindow, clipboard, dialog, shell } from 'electron';
import type {
  IpcMainInvokeEvent,
  MessageBoxOptions,
  OpenDialogOptions,
  SaveDialogOptions,
} from 'electron';

import { APP_NAME } from '../../shared/app-info';
import { appError } from '../../shared/errors';
import { recipeFromProfile } from '../../shared/model/recipe';
import { err, ok } from '../../shared/result';
import type { AppStore } from '../app-store';
import type { FfmpegTools } from '../ffmpeg/tools';
import type { JobQueue } from '../jobs/job-queue';
import type { MediaService } from '../media/media-service';
import { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from '../media/scan';
import type { ProjectService } from '../project/project-service';
import type { InvokeHandlers } from './register';

interface Deps {
  readonly appStore: AppStore;
  readonly projects: ProjectService;
  readonly media: MediaService;
  readonly jobs: JobQueue;
  readonly ffmpeg: FfmpegTools;
  readonly exports: ExportService;
  readonly lastExport: () => string | null;
  readonly masks: MaskBridge;
  readonly apiKeys: ApiKeyStore;
  readonly ai: AiService;
  readonly transcription: TranscriptionService;
  readonly proposals: ProposalService;
  readonly jobRequests: JobRequestService;
  readonly bridge: {
    readonly status: () => BridgeStatus;
    readonly set: (enabled: boolean) => Promise<Result<BridgeStatus>>;
  };
}

function defaultProjectsDir(): string {
  return app.getPath('videos');
}

async function chooseSave(
  event: IpcMainInvokeEvent,
  options: SaveDialogOptions,
): Promise<string | null> {
  const window = BrowserWindow.fromWebContents(event.sender);
  const result =
    window === null
      ? await dialog.showSaveDialog(options)
      : await dialog.showSaveDialog(window, options);
  return result.canceled || result.filePath === '' ? null : result.filePath;
}

async function chooseNewProjectDir(
  event: IpcMainInvokeEvent,
  title: string,
  buttonLabel: string,
  defaultName: string,
): Promise<string | null> {
  const options = {
    title,
    buttonLabel,
    nameFieldLabel: 'Project name:',
    defaultPath: join(defaultProjectsDir(), defaultName),
    properties: ['createDirectory' as const],
  };
  const window = BrowserWindow.fromWebContents(event.sender);
  const result =
    window === null
      ? await dialog.showSaveDialog(options)
      : await dialog.showSaveDialog(window, options);
  return result.canceled || result.filePath === '' ? null : result.filePath;
}

async function showOpen(event: IpcMainInvokeEvent, options: OpenDialogOptions): Promise<string[]> {
  const window = BrowserWindow.fromWebContents(event.sender);
  const result =
    window === null
      ? await dialog.showOpenDialog(options)
      : await dialog.showOpenDialog(window, options);
  return result.canceled ? [] : result.filePaths;
}

async function chooseOne(
  event: IpcMainInvokeEvent,
  options: OpenDialogOptions,
): Promise<string | null> {
  const [selected] = await showOpen(event, options);
  return selected ?? null;
}

async function confirm(event: IpcMainInvokeEvent, options: MessageBoxOptions): Promise<boolean> {
  const window = BrowserWindow.fromWebContents(event.sender);
  const result =
    window === null
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(window, options);
  return result.response === 0;
}

const MEDIA_FILTERS = [
  { name: 'Video and audio', extensions: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS] },
  { name: 'Video', extensions: [...VIDEO_EXTENSIONS] },
  { name: 'Audio', extensions: [...AUDIO_EXTENSIONS] },
];

export function createInvokeHandlers({
  appStore,
  projects,
  media,
  jobs,
  ffmpeg,
  exports,
  lastExport,
  masks,
  apiKeys,
  ai,
  transcription,
  proposals,
  jobRequests,
  bridge,
}: Deps): InvokeHandlers {
  return {
    'app:getInfo': () =>
      Promise.resolve(
        ok({
          name: APP_NAME,
          version: app.getVersion(),
          versions: {
            electron: process.versions.electron,
            chrome: process.versions.chrome,
            node: process.versions.node,
          },
        }),
      ),

    'app:copyText': async (request) => {
      await clipboard.writeText(request.text);
      return ok(null);
    },

    'app:nativeEdit': (request, event) => {
      switch (request.action) {
        case 'undo':
          event.sender.undo();
          break;
        case 'redo':
          event.sender.redo();
          break;
      }
      return Promise.resolve(ok(null));
    },

    'project:getCurrent': () => Promise.resolve(ok(projects.snapshot())),

    'project:create': async (_request, event) => {
      const dir = await chooseNewProjectDir(event, 'New Project', 'Create', 'Untitled Project');
      return dir === null ? ok(null) : projects.create(dir);
    },

    'project:open': async (_request, event) => {
      const selected = await chooseOne(event, {
        title: 'Open Project',
        buttonLabel: 'Open',
        defaultPath: defaultProjectsDir(),
        properties: ['openDirectory', 'openFile'],
        filters: [{ name: 'Projects', extensions: ['sqlite'] }],
      });
      return selected === null ? ok(null) : projects.open(selected);
    },

    'project:openRecent': async (request) => {
      if (!appStore.isRecent(request.path)) {
        return err(appError('VALIDATION', 'That project is not in the recent projects list'));
      }
      return projects.open(request.path);
    },

    'project:saveAs': async (_request, event) => {
      const snapshot = projects.snapshot();
      if (snapshot === null) {
        return err(appError('VALIDATION', 'No project is open'));
      }
      const dir = await chooseNewProjectDir(
        event,
        'Save Project As',
        'Save',
        `${snapshot.name} copy`,
      );
      return dir === null ? ok(null) : projects.saveAs(dir);
    },

    'ai:getStatus': async () => ok(await apiKeys.status()),
    'ai:saveKey': (request) => apiKeys.save(request.key),
    'ai:removeKey': async () => ok(await apiKeys.remove()),
    'ai:describeShots': (request) => ai.describeShots(request.mediaId),
    'assistant:list': () => Promise.resolve(ok(proposals.list())),
    'assistant:jobs': () => Promise.resolve(ok(jobRequests.list())),
    'assistant:decideJob': (request) => jobRequests.decide(request.id, request.allow),
    'assistant:getApplyMode': () =>
      Promise.resolve(ok(appStore.getPreference('assistantApply') ?? 'review')),
    'assistant:setApplyMode': (request) => {
      appStore.setPreference('assistantApply', request.mode);
      return Promise.resolve(ok(null));
    },
    'assistant:getJobMode': () =>
      Promise.resolve(ok(appStore.getPreference('assistantJobs') ?? 'ask')),
    'assistant:setJobMode': (request) => {
      appStore.setPreference('assistantJobs', request.mode);
      return Promise.resolve(ok(null));
    },
    'assistant:bridgeStatus': () => Promise.resolve(ok(bridge.status())),
    'assistant:getPreferences': () =>
      Promise.resolve(ok(appStore.getPreference('assistantPreferences') ?? '')),
    'assistant:setPreferences': (request) => {
      appStore.setPreference('assistantPreferences', request.text.trim());
      return Promise.resolve(ok(null));
    },
    'assistant:setBridge': (request) => bridge.set(request.enabled),
    'assistant:setItem': (request) =>
      Promise.resolve(proposals.setItem(request.proposalId, request.itemId, request.state)),
    'assistant:approveAll': (request) => Promise.resolve(proposals.approveAll(request.proposalId)),
    'assistant:editItem': (request) =>
      Promise.resolve(proposals.editItem(request.proposalId, request.itemId, request.command)),
    'assistant:reject': (request) => Promise.resolve(proposals.reject(request.proposalId)),
    'assistant:apply': (request) => proposals.apply(request.proposalId),
    'assistant:preview': (request) => Promise.resolve(proposals.preview(request.proposalId)),
    'transcription:getStatus': async () => ok(await transcription.status()),
    'transcription:setModel': async (request) => ok(await transcription.setModel(request.id)),
    'transcription:downloadModel': () => {
      transcription.download();
      return Promise.resolve(ok(null));
    },
    'transcription:chooseModelFile': async (_request, event) => {
      const selected = await chooseOne(event, {
        title: 'Choose a speech model',
        buttonLabel: 'Use This Model',
        filters: [{ name: 'whisper.cpp model', extensions: ['bin'] }],
        properties: ['openFile'],
      });
      return selected === null ? ok(await transcription.status()) : transcription.adopt(selected);
    },
    'transcription:removeModel': async () => ok(await transcription.remove()),
    'transcription:getVocabulary': () =>
      Promise.resolve(ok(appStore.getPreference('whisperVocabulary') ?? '')),
    'transcription:setVocabulary': (request) => {
      appStore.setPreference('whisperVocabulary', request.text.trim());
      return Promise.resolve(ok(null));
    },
    'footage:notes': (request) => {
      const target = projects.currentTarget();
      return Promise.resolve(
        ok(target === null ? [] : listNotes(target.db, request.mediaId, request.source)),
      );
    },
    'footage:editDescription': (request) =>
      Promise.resolve(ai.editDescription(request.id, request.text)),
    'project:close': () => projects.close(),
    'project:clearExportCache': () => {
      const target = projects.currentTarget();
      if (target === null) {
        return Promise.resolve(err(appError('VALIDATION', 'No project is open')));
      }
      const exporting = jobs
        .list()
        .some(
          (job) => job.kind === 'export' && (job.status === 'running' || job.status === 'queued'),
        );
      if (exporting) {
        return Promise.resolve(
          err(appError('VALIDATION', 'Wait for the export to finish before clearing its cache')),
        );
      }
      return Promise.resolve(ok({ freedBytes: clearExportCache(target.dir) }));
    },

    'recents:list': () => Promise.resolve(ok(appStore.listRecents())),

    'recents:remove': (request) => {
      appStore.removeRecent(request.path);
      return Promise.resolve(ok(null));
    },

    'edit:apply': (request) => projects.applyEdit(request.command, 'user'),
    'edit:undo': () => projects.undo(),
    'edit:redo': () => projects.redo(),

    'ffmpeg:getStatus': async () => ok(await ffmpeg.status()),

    'ffmpeg:chooseDir': async (_request, event) => {
      const selected = await chooseOne(event, {
        title: 'Locate FFmpeg',
        buttonLabel: 'Use This Folder',
        defaultPath: '/opt/homebrew/bin',
        properties: ['openDirectory'],
      });
      if (selected !== null) {
        appStore.setPreference('ffmpegDir', selected);
        ffmpeg.invalidate();
      }
      return ok(await ffmpeg.status());
    },

    'settings:get': () => Promise.resolve(ok(appStore.settings())),
    'settings:update': (request) => Promise.resolve(ok(appStore.updateSettings(request))),

    'library:get': () => Promise.resolve(ok(media.library())),
    'timeline:get': () => Promise.resolve(ok(projects.timeline())),

    'media:import': async (request, event) => {
      const role = request.role ?? 'footage';
      const paths = await showOpen(
        event,
        role === 'reference'
          ? {
              title: 'Import Reference (read-only — never placed on a timeline)',
              buttonLabel: 'Import as Reference',
              properties:
                request.mode === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'],
              ...(request.mode === 'folder' ? {} : { filters: MEDIA_FILTERS }),
            }
          : request.mode === 'folder'
            ? {
                title: 'Import Folder',
                buttonLabel: 'Import',
                properties: ['openDirectory', 'multiSelections'],
              }
            : {
                title: 'Import Media',
                buttonLabel: 'Import',
                properties: ['openFile', 'multiSelections'],
                filters: MEDIA_FILTERS,
              },
      );
      if (paths.length === 0) {
        return ok(null);
      }
      const started = media.startImport(paths, role);
      return started.ok ? ok({ jobId: started.value }) : started;
    },

    'media:checkMissing': async () => ok(await media.checkMissing()),
    'media:styleProfile': (request) => Promise.resolve(ok(media.styleProfile(request.mediaId))),
    'media:rhythm': (request) => Promise.resolve(ok(media.rhythm(request.mediaId))),
    'recipes:list': () => Promise.resolve(ok(projects.recipes())),
    'recipes:fromReference': async (request) => {
      const item = media.library().media.find((candidate) => candidate.id === request.mediaId);
      const profile = media.styleProfile(request.mediaId);
      if (item?.role !== 'reference' || profile === null) {
        return err(appError('VALIDATION', 'Analyse a reference before making a recipe from it'));
      }
      const name = item.fileName.replace(/\.[^.]+$/, '');
      const recipe = recipeFromProfile(name, profile, media.rhythm(request.mediaId));
      const applied = await projects.applyEdit(
        { type: 'recipe.create', recipeId: request.recipeId, recipe },
        'user',
      );
      return applied.ok ? ok({ recipeId: request.recipeId }) : applied;
    },
    'recipes:generate': async (request) => {
      const command = generateCommand(projects, media, request.recipeId, request.musicMediaId);
      if (!command.ok) {
        return command;
      }
      const applied = await projects.applyEdit(command.value, 'user');
      return applied.ok ? ok({ sequenceId: command.value.sequence.id }) : applied;
    },
    'export:start': async (request, event) => {
      const sequence = projects
        .timeline()
        .sequences.find((candidate) => candidate.sequence.id === request.sequenceId);
      if (sequence === undefined) {
        return err(appError('NOT_FOUND', 'That sequence is no longer in the project'));
      }
      const extension = request.settings.container;
      const output = await chooseSave(event, {
        title: 'Export',
        defaultPath: join(app.getPath('videos'), `${sequence.sequence.name}.${extension}`),
        filters: [
          {
            name: extension === 'mov' ? 'QuickTime movie' : 'MPEG-4 video',
            extensions: [extension],
          },
        ],
      });
      if (output === null) {
        return ok(null);
      }
      const started = exports.start(request.sequenceId, request.settings, output, request.texts);
      return started.ok ? ok({ jobId: started.value }) : started;
    },
    'masks:result': (request) => {
      masks.answer(
        request.requestId,
        request.error === null
          ? ok({ masks: request.masks, landmarks: request.landmarks })
          : err(appError('INTERNAL', `Person masks failed: ${request.error}`)),
      );
      return Promise.resolve(ok(null));
    },
    'captions:read': async (_request, event) => {
      const selected = await chooseOne(event, {
        title: 'Import captions',
        filters: [{ name: 'Subtitles', extensions: ['srt'] }],
        properties: ['openFile'],
      });
      if (selected === null) {
        return ok(null);
      }
      const info = await stat(selected);
      if (info.size > 5 * 1024 * 1024) {
        return err(appError('VALIDATION', 'That file is too large to be captions.'));
      }
      return parseSrt(await readFile(selected, 'utf8'));
    },
    'export:revealLast': () => {
      const last = lastExport();
      if (last !== null) {
        shell.showItemInFolder(last);
      }
      return Promise.resolve(ok(null));
    },
    'colour:measure': (request) =>
      media.measureLook(request.mediaId, request.fromSeconds, request.durationSeconds),
    'luts:import': async (_request, event) => {
      const target = projects.currentTarget();
      if (target === null) {
        return err(appError('VALIDATION', 'No project is open'));
      }
      const selected = await chooseOne(event, {
        title: 'Import LUT',
        filters: [{ name: '3D LUT', extensions: ['cube'] }],
        properties: ['openFile'],
      });
      return selected === null ? ok(null) : importLut(target.db, selected);
    },
    'luts:list': () => {
      const target = projects.currentTarget();
      return Promise.resolve(ok(target === null ? [] : listLuts(target.db)));
    },
    'luts:data': (request) => {
      const target = projects.currentTarget();
      const lut = target === null ? undefined : getLut(target.db, request.id);
      return Promise.resolve(
        lut === undefined
          ? err(appError('NOT_FOUND', 'That LUT is no longer in the project'))
          : ok({ size: lut.size, values: Array.from(lut.data) }),
      );
    },
    'text:listStyles': () => Promise.resolve(ok(appStore.textStyles())),
    'text:saveStyle': (request) =>
      Promise.resolve(ok(appStore.saveTextStyle(request.name, request.style))),
    'text:deleteStyle': (request) => {
      appStore.deleteTextStyle(request.id);
      return Promise.resolve(ok(null));
    },
    'grades:list': () => Promise.resolve(ok(appStore.gradePresets())),
    'grades:save': (request) =>
      Promise.resolve(ok(appStore.saveGradePreset(request.name, request.colour))),
    'grades:delete': (request) => {
      appStore.deleteGradePreset(request.id);
      return Promise.resolve(ok(null));
    },
    'templates:list': () => Promise.resolve(ok(appStore.templates())),
    'templates:save': (request) => Promise.resolve(ok(appStore.saveTemplate(request.recipe))),
    'templates:delete': (request) => {
      appStore.deleteTemplate(request.id);
      return Promise.resolve(ok(null));
    },
    'media:detectBeats': (request) => {
      const started = media.detectBeats(request.mediaIds);
      return Promise.resolve(started.ok ? ok(null) : started);
    },

    'media:relink': async (request, event) => {
      const original = media.mediaPath(request.mediaId);
      if (original === null) {
        return err(appError('NOT_FOUND', 'That media item no longer exists'));
      }
      const candidate = await chooseOne(event, {
        title: `Locate "${original.split('/').pop() ?? ''}"`,
        buttonLabel: 'Relink',
        properties: ['openFile'],
        filters: MEDIA_FILTERS,
      });
      if (candidate === null) {
        return ok({ relinked: 0 });
      }
      const result = await media.relink(request.mediaId, candidate);
      return result.ok ? ok({ relinked: result.value }) : result;
    },

    'media:remove': async (request, event) => {
      const count = request.mediaIds.length;
      const confirmed = await confirm(event, {
        type: 'question',
        buttons: ['Remove', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message:
          count === 1
            ? 'Remove this item from the project?'
            : `Remove ${String(count)} items from the project?`,
        detail: 'The original files on disk are not deleted. You can undo this.',
      });
      if (!confirmed) {
        return ok({ removed: false });
      }
      const result = await projects.applyEdit(
        { type: 'media.remove', mediaIds: request.mediaIds },
        'user',
      );
      return result.ok ? ok({ removed: true }) : result;
    },

    'media:denoise': (request) => {
      const result = media.createDenoised(request.mediaIds);
      return Promise.resolve(result.ok ? ok(null) : result);
    },
    'footage:search': (request) => {
      const target = projects.currentTarget();
      return Promise.resolve(ok(target === null ? [] : searchNotes(target.db, request.query)));
    },
    'transcript:export': async (request, event) => {
      const transcript = media.transcript(request.mediaId);
      if (!transcript.ok) {
        return transcript;
      }
      const path = await chooseSave(event, {
        title: 'Export Transcript',
        defaultPath: join(app.getPath('documents'), `${transcript.value.name}.${request.format}`),
        filters: [
          request.format === 'srt'
            ? { name: 'Subtitles', extensions: ['srt'] }
            : { name: 'Text', extensions: ['txt'] },
        ],
      });
      if (path === null) {
        return ok(false);
      }
      const content =
        request.format === 'srt'
          ? transcriptSrt(transcript.value.transcript)
          : transcriptText(transcript.value.transcript);
      await writeFile(path, content, 'utf8');
      return ok(true);
    },
    'transcript:correct': (request) =>
      Promise.resolve(
        media.correctTranscript(request.mediaId, request.start, request.count, request.text),
      ),
    'transcript:restore': (request) =>
      Promise.resolve(media.restoreWhisperText(request.mediaId, request.start, request.count)),
    'media:transcribe': (request) => {
      const result = media.transcribe(request.mediaIds);
      return Promise.resolve(result.ok ? ok(null) : result);
    },
    'media:analyseShots': (request) => {
      const result = media.analyseShots(request.mediaIds);
      return Promise.resolve(result.ok ? ok(null) : result);
    },
    'media:makeMasks': (request) => {
      const result = media.createMasks(request.mediaIds);
      return Promise.resolve(result.ok ? ok(null) : result);
    },
    'media:createProxies': (request) => {
      const result = media.createProxies(request.mediaIds);
      return Promise.resolve(result.ok ? ok(null) : result);
    },

    'media:regenerate': (request) => {
      const result = media.regenerate(request.mediaIds);
      return Promise.resolve(result.ok ? ok(null) : result);
    },

    'menu:context': async (request, event) => {
      const chosen = await popupContextMenu(event.sender, request.items);
      return ok({ chosen });
    },
    'media:reveal': (request) => {
      const path = media.mediaPath(request.mediaId);
      if (path === null) {
        return Promise.resolve(err(appError('NOT_FOUND', 'That media item no longer exists')));
      }
      shell.showItemInFolder(path);
      return Promise.resolve(ok(null));
    },

    'jobs:list': () => Promise.resolve(ok(jobs.list())),

    'jobs:cancel': (request) => {
      jobs.cancel(request.jobId);
      return Promise.resolve(ok(null));
    },
  };
}
