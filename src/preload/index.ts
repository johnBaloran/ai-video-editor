import { contextBridge } from 'electron';

import type { RendererApi } from '../shared/api';

// Phase 1 scaffold: static info only. The typed IPC registry (docs/ARCHITECTURE.md §3)
// replaces this with generated invoke wrappers.
const api: RendererApi = {
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
};

contextBridge.exposeInMainWorld('api', api);
