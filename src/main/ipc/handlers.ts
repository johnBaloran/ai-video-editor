import { join } from 'node:path';

import { app, BrowserWindow, dialog } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';

import { APP_NAME } from '../../shared/app-info';
import { appError } from '../../shared/errors';
import type { FfmpegStatus } from '../../shared/ffmpeg';
import { err, ok } from '../../shared/result';
import type { AppStore } from '../app-store';
import { getFfmpegStatus } from '../ffmpeg/discovery';
import type { ProjectService } from '../project/project-service';
import type { InvokeHandlers } from './register';

interface Deps {
  readonly appStore: AppStore;
  readonly projects: ProjectService;
}

function defaultProjectsDir(): string {
  return app.getPath('videos');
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

async function chooseDirectory(
  event: IpcMainInvokeEvent,
  title: string,
  buttonLabel: string,
  allowProjectFile: boolean,
): Promise<string | null> {
  const options = {
    title,
    buttonLabel,
    defaultPath: defaultProjectsDir(),
    properties: allowProjectFile
      ? (['openDirectory', 'openFile'] as const)
      : (['openDirectory', 'createDirectory'] as const),
    ...(allowProjectFile ? { filters: [{ name: 'Projects', extensions: ['sqlite'] }] } : {}),
  };
  const window = BrowserWindow.fromWebContents(event.sender);
  const result =
    window === null
      ? await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
      : await dialog.showOpenDialog(window, { ...options, properties: [...options.properties] });
  const [selected] = result.filePaths;
  return result.canceled || selected === undefined ? null : selected;
}

function ffmpegStatus(appStore: AppStore): Promise<FfmpegStatus> {
  return getFfmpegStatus(appStore.getPreference('ffmpegDir') ?? null);
}

export function createInvokeHandlers({ appStore, projects }: Deps): InvokeHandlers {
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
      const selected = await chooseDirectory(event, 'Open Project', 'Open', true);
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

    'project:close': () => projects.close(),

    'recents:list': () => Promise.resolve(ok(appStore.listRecents())),

    'recents:remove': (request) => {
      appStore.removeRecent(request.path);
      return Promise.resolve(ok(null));
    },

    'edit:apply': (request) => projects.applyEdit(request.command, 'user'),
    'edit:undo': () => projects.undo(),
    'edit:redo': () => projects.redo(),

    'ffmpeg:getStatus': async () => ok(await ffmpegStatus(appStore)),

    'ffmpeg:chooseDir': async (_request, event) => {
      const selected = await chooseDirectory(event, 'Locate FFmpeg', 'Use This Folder', false);
      if (selected !== null) {
        appStore.setPreference('ffmpegDir', selected);
      }
      return ok(await ffmpegStatus(appStore));
    },
  };
}
