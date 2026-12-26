import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // `y-monaco` imports a path that Monaco no longer has. `vite.config.ts` has the same alias.
  resolve: { alias: { 'monaco-editor/esm/vs/editor/editor.api.js': 'monaco-editor' } },
  test: {
    name: 'web',
    server: { deps: { inline: ['y-monaco'] } },
    globals: true,
    environment: 'jsdom',
    testTimeout: 20000,
    setupFiles: ['./src/setupTests.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    env: {
      VITE_API_URL: '',
      VITE_API_BASE_URL: '',
      VITE_WS_URL: '',
    },
  },
});
