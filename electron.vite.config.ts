import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {},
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
