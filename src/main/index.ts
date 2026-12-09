import { join } from 'node:path';

import { app, BrowserWindow } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';

import { APP_NAME } from '../shared/app-info';
import type { EventChannel, EventPayload } from '../shared/ipc';
import { AppStore } from './app-store';
import { createInvokeHandlers } from './ipc/handlers';
import { registerInvokeHandlers } from './ipc/register';
import { installApplicationMenu } from './menu';
import { ProjectService } from './project/project-service';
import { hardenWebContents, isAppUrl, SECURE_WEB_PREFERENCES } from './security';

const devServerUrl = process.env['ELECTRON_RENDERER_URL'];

// Lets end-to-end tests run against an isolated userData folder. Must be set before 'ready'.
const userDataOverride = process.env['AVE_USER_DATA_DIR'];
if (userDataOverride !== undefined && userDataOverride !== '') {
  app.setPath('userData', userDataOverride);
}

app.setName(APP_NAME);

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

void app.whenReady().then(() => {
  const appStore = AppStore.open(join(app.getPath('userData'), 'app.sqlite'));
  const projects = new ProjectService(appStore, (snapshot) => {
    broadcast('project:changed', snapshot);
  });

  registerInvokeHandlers(createInvokeHandlers({ appStore, projects }), isTrustedSender);

  installApplicationMenu((action) => {
    const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    target?.webContents.send('menu:action', action);
  });

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });

  app.on('will-quit', () => {
    projects.shutdown();
    appStore.close();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
