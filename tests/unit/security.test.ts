import { describe, expect, it } from 'vitest';

import { isAppUrl, SECURE_WEB_PREFERENCES } from '../../src/main/security';

describe('SECURE_WEB_PREFERENCES', () => {
  it('enforces isolation and sandboxing', () => {
    expect(SECURE_WEB_PREFERENCES).toMatchObject({
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    });
  });
});

describe('isAppUrl', () => {
  const dev = 'http://localhost:5173';

  it('allows the dev server and packaged files', () => {
    expect(isAppUrl('http://localhost:5173/index.html', dev)).toBe(true);
    expect(isAppUrl('file:///Applications/App.app/index.html', undefined)).toBe(true);
  });

  it('blocks external sites', () => {
    expect(isAppUrl('https://example.com', dev)).toBe(false);
    expect(isAppUrl('http://localhost:5173.evil.com', undefined)).toBe(false);
  });
});
