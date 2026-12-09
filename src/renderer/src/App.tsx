import type { ReactElement } from 'react';

import { APP_NAME } from '../../shared/app-info';

export function App(): ReactElement {
  const { versions } = window.api;

  return (
    <main className="flex h-screen flex-col items-center justify-center gap-2 bg-neutral-950 text-neutral-200">
      <h1 className="text-2xl font-semibold tracking-tight">{APP_NAME}</h1>
      <p className="text-sm text-neutral-500" data-testid="versions">
        Electron {versions.electron} · Chromium {versions.chrome} · Node {versions.node}
      </p>
    </main>
  );
}
