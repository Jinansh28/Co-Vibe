import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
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

/** The code editor is most of the download. Nobody needs it before the sign-in (BUG-085). */
const editorLoadsLater: Plugin = {
  name: 'editor-loads-later',
  apply: 'build',
  generateBundle(_, bundle) {
    const first = new Set(
      Object.values(bundle).flatMap((file) =>
        file.type === 'chunk' && file.isEntry ? [file.fileName] : []
      )
    );
    // The set grows while it is read, so this also follows what the imported files import.
    for (const name of first) {
      const file = bundle[name];
      if (file?.type !== 'chunk') continue;
      if (file.moduleIds.some((id) => id.includes('monaco-editor')))
        this.error(`The first page would download the code editor with ${name}`);
      for (const imported of file.imports) first.add(imported);
    }
  },
};

export default defineConfig({
  plugins: [react(), editorLoadsLater],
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
