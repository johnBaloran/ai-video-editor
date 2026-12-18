import { generateCommand } from './recipes/generate';
import { validateEdit } from './project/edit-engine';
import type { BridgeStatus } from '../shared/ai/status';
import { appError } from '../shared/errors';
import { err, ok } from '../shared/result';
import { ExportService } from './export/export-service';
import { AiService } from './ai/ai-service';
import { assistantHandler } from './ai/assistant-api';
import { AssistantSocket, bridgeCommand } from './ai/assistant-socket';
import { grabStills } from './ai/frames';
import { JobRequestService } from './ai/job-requests';
import { runJob } from './ai/run-job';
import { openDemo } from './dev/demo';
import { ProposalService } from './ai/proposals';
import { getMediaRecord } from './media/media-repository';
import { mediaLookupFor } from './timeline/timeline-handlers';
import { ModelStore } from './transcription/model-store';
import { TranscriptionService } from './transcription/transcription-service';
import { ApiKeyStore } from './ai/api-key-store';
import { fakeClaudeClient, httpClaudeClient } from './ai/claude-client';
import { workerFrameMeter } from './media/frame-meter-worker';
import { MaskBridge } from './media/mask-bridge';
import { redIsPerson } from './media/red-key-masks';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { app, BrowserWindow, safeStorage } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';

import { APP_NAME } from '../shared/app-info';
import type { EventChannel, EventPayload } from '../shared/ipc';
import { AppStore } from './app-store';
import { FfmpegTools } from './ffmpeg/tools';
import { createInvokeHandlers } from './ipc/handlers';
import { registerInvokeHandlers } from './ipc/register';
import { JobQueue } from './jobs/job-queue';
import { handleMediaScheme, registerMediaScheme } from './media/media-protocol';
import { MediaService } from './media/media-service';
import { analyseBeatsInWorker } from './media/beat-runner';
import { installApplicationMenu } from './menu';
import { ProjectService } from './project/project-service';
import { hardenWebContents, isAppUrl, SECURE_WEB_PREFERENCES } from './security';

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
/** The last finished export, for "Show in Finder" (the renderer never sends a path). */
let lastExport: string | null = null;
/** The renderer's mask worker, reached through the app window. */
const maskBridge = new MaskBridge((request) => {
  const window = BrowserWindow.getAllWindows()[0];
  if (window === undefined) {
    return false;
  }
  window.webContents.send('masks:process', request);
  return true;
});

// Lets end-to-end tests run against an isolated userData folder. Must be set before 'ready'.
const userDataOverride = process.env['AVE_USER_DATA_DIR'];
if (userDataOverride !== undefined && userDataOverride !== '') {
  mkdirSync(userDataOverride, { recursive: true });
  app.setPath('userData', userDataOverride);
}

app.setName(APP_NAME);
registerMediaScheme();

function broadcast<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(channel, payload);
  }
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url;
  return url !== undefined && isAppUrl(url, devServerUrl);
}

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: APP_NAME,
    show: false,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      preload: join(__dirname, '../preload/index.js'),
    },
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  if (devServerUrl !== undefined) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return window;
}

app.on('web-contents-created', (_event, contents) => {
  hardenWebContents(contents, devServerUrl);
});

/**
 * One copy of the app per data folder: a second copy would share the project database and the
 * Claude Code connection (and remove the first one's when it quits). A second launch focuses the
 * first window instead. It retries for a few seconds, so a copy restarted while the old one is
 * still quitting (the dev server does this) waits rather than closing.
 */
async function singleInstance(): Promise<boolean> {
  for (let attempt = 0; attempt < 15; attempt += 1) {
    if (app.requestSingleInstanceLock()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return false;
}

app.on('second-instance', () => {
  const window = BrowserWindow.getAllWindows()[0];
  if (window !== undefined) {
    if (window.isMinimized()) {
      window.restore();
    }
    window.focus();
  }
});

void app.whenReady().then(async () => {
  if (!(await singleInstance())) {
    app.quit();
    return;
  }
  const appStore = AppStore.open(join(app.getPath('userData'), 'app.sqlite'));
  const ffmpeg = new FfmpegTools(() => appStore.getPreference('ffmpegDir') ?? null);
  const apiKeys = new ApiKeyStore(
    {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptStringAsync(plain),
      decrypt: async (cipher) => (await safeStorage.decryptStringAsync(cipher)).result,
    },
    {
      cipher: () => appStore.getPreference('claudeKeyCipher'),
      hint: () => appStore.getPreference('claudeKeyHint'),
      enabled: () => appStore.settings().aiEnabled,
      save: (cipher, hint) => {
        if (cipher === null || hint === null) {
          appStore.removePreference('claudeKeyCipher');
          appStore.removePreference('claudeKeyHint');
        } else {
          appStore.setPreference('claudeKeyCipher', cipher);
          appStore.setPreference('claudeKeyHint', hint);
        }
      },
    },
  );
  const jobs = new JobQueue((summaries) => {
    broadcast('jobs:changed', summaries);
  });
  const transcription = new TranscriptionService({
    models: new ModelStore(join(app.getPath('userData'), 'models')),
    jobs,
    modelId: () => appStore.getPreference('whisperModel'),
    setModelId: (id) => {
      appStore.setPreference('whisperModel', id);
    },
    // Automated tests swap whisper.cpp for a stand-in that prints a fixed transcript.
    ...(process.env['AVE_TEST_WHISPER'] === undefined
      ? {}
      : { testWhisper: process.env['AVE_TEST_WHISPER'] }),
  });

  // ProjectService and MediaService reference each other through these callbacks.
  let media: MediaService | null = null;
  const proposals = new ProposalService({
    sequence: (sequenceId) =>
      projects.timeline().sequences.find((candidate) => candidate.sequence.id === sequenceId) ??
      null,
    media: () => {
      const target = projects.currentTarget();
      return target === null ? () => undefined : mediaLookupFor(target.db);
    },
    clipName: (sequenceId, clipId) => {
      const target = projects.currentTarget();
      const clip = projects
        .timeline()
        .sequences.find((candidate) => candidate.sequence.id === sequenceId)
        ?.clips.find((candidate) => candidate.id === clipId);
      return target === null || clip === undefined
        ? null
        : (getMediaRecord(target.db, clip.mediaId)?.fileName ?? null);
    },
    applyAi: (command, label) => projects.applyEdit(command, 'ai', label),
    validate: (command) => {
      const target = projects.currentTarget();
      return target === null
        ? err(appError('VALIDATION', 'No project is open'))
        : validateEdit(target, command);
    },
    checkFix: (fix) =>
      media === null
        ? err(appError('VALIDATION', 'No project is open'))
        : media.checkTranscriptFix(fix.mediaId, fix.start, fix.count, fix.before),
    applyFix: (fix) =>
      media === null
        ? err(appError('VALIDATION', 'No project is open'))
        : media.correctTranscript(fix.mediaId, fix.start, fix.count, fix.text, 'ai', fix.before),
    recipeName: (recipeId) =>
      projects.recipes().find((stored) => stored.id === recipeId)?.recipe.name ?? null,
    onChanged: (list) => {
      broadcast('assistant:changed', list);
    },
    onDecision: (made) => {
      appStore.recordDecision(made);
    },
  });
  let projectPath: string | null = null;
  const projects = new ProjectService(appStore, (snapshot) => {
    // Proposals belong to the project they were made for.
    if ((snapshot?.path ?? null) !== projectPath) {
      projectPath = snapshot?.path ?? null;
      proposals.clear();
    }
    broadcast('project:changed', snapshot);
    broadcast('timeline:changed', projects.timeline());
    broadcast('recipes:changed', projects.recipes());
    void media?.onProjectChanged();
  });
  media = new MediaService({
    projects,
    jobs,
    tools: () => ffmpeg.tools(),
    settings: () => appStore.settings(),
    onLibraryChanged: () => {
      broadcast('library:changed', media?.library() ?? { media: [], collections: [] });
    },
    onImportFinished: (report) => {
      broadcast('media:importFinished', report);
    },
    analyseBeats: analyseBeatsInWorker,
    // Automated tests can swap MediaPipe for a known mask (red = person).
    segmentFrames:
      process.env['AVE_TEST_MASKS'] === 'red' ? redIsPerson : (batch) => maskBridge.segment(batch),
    frameMeter: workerFrameMeter,
    transcriber: () => transcription.tools(),
    vocabulary: () => appStore.getPreference('whisperVocabulary') ?? '',
  });
  const mediaService = media;
  const jobRequests = new JobRequestService({
    mode: () => appStore.getPreference('assistantJobs') ?? 'ask',
    names: (mediaIds) => {
      const library = mediaService.library().media;
      const names = mediaIds.map((id) => library.find((item) => item.id === id)?.fileName);
      const missing = names.findIndex((name) => name === undefined);
      return missing === -1
        ? ok(names.filter((name) => name !== undefined))
        : err(appError('NOT_FOUND', `No media with id ${mediaIds[missing] ?? ''} in the project`));
    },
    run: (request) =>
      runJob(
        {
          projects,
          media: mediaService,
          vocabulary: () => appStore.getPreference('whisperVocabulary') ?? '',
          setVocabulary: (text) => {
            appStore.setPreference('whisperVocabulary', text);
          },
          onNotesChanged: (mediaId) => {
            broadcast('footage:notesChanged', { mediaId });
          },
        },
        request,
      ),
    onChanged: (list) => {
      broadcast('assistant:jobsChanged', list);
    },
  });
  const assistantSocket = new AssistantSocket(
    join(app.getPath('userData'), 'assistant'),
    assistantHandler({
      projects,
      media: mediaService,
      proposals,
      jobs: jobRequests,
      autoApply: () => appStore.getPreference('assistantApply') === 'auto',
      generate: (recipeId, musicMediaId, timing) =>
        generateCommand(projects, mediaService, recipeId, musicMediaId, timing),
      stills: async (mediaId, at, count) => {
        const target = projects.currentTarget();
        const record = target === null ? undefined : getMediaRecord(target.db, mediaId);
        if (record === undefined) {
          return err(appError('NOT_FOUND', 'No media with that id'));
        }
        const tools = await ffmpeg.tools();
        if (!tools.ok) {
          return tools;
        }
        return grabStills({
          ffmpeg: tools.value.ffmpeg,
          record,
          at,
          count,
          signal: AbortSignal.timeout(60_000),
        });
      },
      style: () => ({
        preferences: appStore.getPreference('assistantPreferences') ?? '',
        decisions: appStore.decisions(),
      }),
    }),
  );
  const bridgeStatus = (): BridgeStatus => ({
    enabled: appStore.getPreference('claudeCodeBridge') ?? false,
    listening: assistantSocket.listening(),
    command: bridgeCommand(
      process.execPath,
      join(app.getAppPath(), 'out', 'main', 'mcp-bridge.js'),
      assistantSocket.socketPath,
      assistantSocket.tokenPath,
    ),
  });
  if (appStore.getPreference('claudeCodeBridge') === true) {
    void assistantSocket.start();
  }
  // The connection can close underneath the app (its socket file removed): tell the panels, so
  // they can offer to reopen it, instead of looking connected.
  let lastBridge = '';
  const bridgeWatch = setInterval(() => {
    // A project whose folder was moved or renamed outside the app is closed, not written to.
    void projects.closeIfMoved().then((moved) => {
      if (moved.ok && moved.value !== null) {
        broadcast('project:moved', { folder: moved.value });
      }
    });
    const status = bridgeStatus();
    const key = `${String(status.enabled)}/${String(status.listening)}`;
    if (key !== lastBridge) {
      lastBridge = key;
      broadcast('assistant:bridgeChanged', status);
    }
  }, 2000);

  handleMediaScheme((request) => mediaService.resolveAsset(request.asset, request.mediaId));
  registerInvokeHandlers(
    createInvokeHandlers({
      appStore,
      projects,
      media: mediaService,
      jobs,
      ffmpeg,
      exports: new ExportService({
        projects,
        jobs,
        tools: () => ffmpeg.tools(),
        onFinished: (output) => {
          lastExport = output;
        },
      }),
      lastExport: () => lastExport,
      masks: maskBridge,
      apiKeys,
      transcription,
      proposals,
      jobRequests,
      bridge: {
        status: bridgeStatus,
        set: async (enabled) => {
          appStore.setPreference('claudeCodeBridge', enabled);
          if (!enabled) {
            await assistantSocket.stop();
          } else {
            const started = await assistantSocket.start();
            if (!started.ok) {
              return started;
            }
          }
          const status = bridgeStatus();
          broadcast('assistant:bridgeChanged', status);
          return ok(status);
        },
      },
      ai: new AiService({
        projects,
        jobs,
        tools: () => ffmpeg.tools(),
        keys: apiKeys,
        // Automated tests swap Claude for a stand-in (no network, no key spent).
        client:
          process.env['AVE_TEST_CLAUDE'] === 'fake'
            ? fakeClaudeClient()
            : httpClaudeClient(() => apiKeys.key()),
        onNotesChanged: (mediaId) => {
          broadcast('footage:notesChanged', { mediaId });
        },
      }),
    }),
    isTrustedSender,
  );

  installApplicationMenu((action) => {
    const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    target?.webContents.send('menu:action', action);
  });

  createMainWindow();

  // `npm run dev:demo`: open (or make) a project from generated media.
  const demoDir = process.env['AVE_DEMO_DIR'];
  if (demoDir !== undefined && demoDir !== '') {
    void openDemo({
      dir: demoDir,
      ffmpeg: async () => {
        const tools = await ffmpeg.tools();
        return tools.ok ? tools.value.ffmpeg : null;
      },
      projects,
      media: mediaService,
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });

  app.on('will-quit', () => {
    clearInterval(bridgeWatch);
    void assistantSocket.stop();
    jobs.cancelAll();
    projects.shutdown();
    appStore.close();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
