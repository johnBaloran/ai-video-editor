import type { WebContents, WebPreferences } from 'electron';

/**
 * Non-negotiable renderer settings (CLAUDE.md rule 2). Every BrowserWindow must use these.
 * Asserted by tests/unit/security.test.ts and tests/e2e/app.spec.ts.
 */
export const SECURE_WEB_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  webviewTag: false,
  spellcheck: false,
} as const satisfies WebPreferences;

/** True if `url` is the app's own renderer (dev server or packaged file). */
export function isAppUrl(url: string, devServerUrl: string | undefined): boolean {
  if (devServerUrl !== undefined && url.startsWith(devServerUrl)) {
    return true;
  }
  return url.startsWith('file://');
}

/**
 * Locks down a WebContents: no new windows, no navigation away from the app,
 * no permission grants except fullscreen.
 */
export function hardenWebContents(contents: WebContents, devServerUrl: string | undefined): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));

  contents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url, devServerUrl)) {
      event.preventDefault();
    }
  });

  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  // Only fullscreen (for the viewer) is ever granted; camera, mic, location etc. are refused.
  contents.session.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'fullscreen');
  });
}
