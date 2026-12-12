import { resolve } from 'node:path';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        // The app, and the Claude Code bridge (a separate Node script started by Claude Code).
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'mcp-bridge': resolve(__dirname, 'src/bridge/mcp-bridge.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      // Sandboxed preloads cannot require node_modules at runtime: bundle everything.
      externalizeDeps: false,
    },
  },
  renderer: {
    plugins: [react(), tailwindcss()],
  },
});
