import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

const apiModules = resolve(__dirname, '../apps/api/node_modules');

export default defineConfig({
  test: {
    name: 'integration',
    globals: true,
    environment: 'node',
    include: ['security/**/*.test.ts', 'collaboration/**/*.test.ts', 'acceptance/local/*.test.ts'],
    alias: {
      'cloudflare:workers': resolve(__dirname, '../apps/api/tests/mocks/cloudflare-workers.ts'),
      yjs: resolve(apiModules, 'yjs/dist/yjs.mjs'),
      'y-protocols/sync.js': resolve(apiModules, 'y-protocols/sync.js'),
      'lib0/encoding.js': resolve(apiModules, 'lib0/encoding.js'),
      'lib0/decoding.js': resolve(apiModules, 'lib0/decoding.js'),
    },
  },
});
