import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** The same as on Cloudflare Pages, so the browser tests show what these headers block. */
const headers = Object.fromEntries(
  Array.from(
    readFileSync(new URL('./public/_headers', import.meta.url), 'utf8').matchAll(
      /^[ \t]+([\w-]+):[ \t]*(.+?)\r?$/gm
    ),
    ([, name, value]) => [name, value]
  )
);

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    headers,
    strictPort: false,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
  },
  preview: { headers },
  resolve: {
    alias: {
      'monaco-editor/esm/vs/editor/editor.api.js': 'monaco-editor',
    },
  },
  build: {
    chunkSizeWarningLimit: 5000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Every page needs this helper. In the editor's file it would load the editor everywhere.
          if (id.includes('vite/preload-helper')) return 'vendor';
          if (id.includes('node_modules')) {
            if (id.includes('monaco-editor') || id.includes('@monaco-editor')) {
              return 'monaco-vendor';
            }
            if (id.includes('yjs') || id.includes('y-protocols') || id.includes('y-websocket')) {
              return 'collab-vendor';
            }
            if (id.includes('@supabase')) {
              return 'supabase-vendor';
            }
            if (id.includes('react') || id.includes('react-dom') || id.includes('zustand')) {
              return 'react-vendor';
            }
            return 'vendor';
          }
        },
      },
    },
  },
});
