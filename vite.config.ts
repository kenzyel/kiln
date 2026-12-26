import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('@codemirror/lang-') ||
            id.includes('@lezer/javascript') ||
            id.includes('@lezer/rust') ||
            id.includes('@lezer/python') ||
            id.includes('@lezer/json') ||
            id.includes('@lezer/markdown') ||
            id.includes('@lezer/css') ||
            id.includes('@lezer/html')
          ) {
            return 'codemirror-langs';
          }
          if (id.includes('@codemirror/') || id.includes('@lezer/')) {
            return 'codemirror-core';
          }
          if (id.includes('@xterm/')) {
            return 'xterm';
          }
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/scheduler/') ||
            id.includes('node_modules/zustand/')
          ) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [],
  },
});
