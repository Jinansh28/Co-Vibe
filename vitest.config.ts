import { defineConfig } from 'vitest/config';

/**
 * Shared Vitest options applied when running from the monorepo root.
 * Per-app/package environments and include globs live in each project's
 * `vitest.config.ts` and are composed via `vitest.workspace.ts`.
 */
export default defineConfig({
  test: {
    globals: true,
    // On GitHub, a failed test is also named on the page of the run, which needs no sign-in.
    reporters: process.env.GITHUB_ACTIONS === 'true' ? ['default', 'github-actions'] : ['default'],
    fileParallelism: true,
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      reportsDirectory: './coverage',
      include: [
        'apps/api/src/**/*.ts',
        'apps/runtime/src/**/*.ts',
        'apps/web/src/**/*.{ts,tsx}',
        'packages/agent/src/**/*.ts',
        'packages/collaboration/src/**/*.ts',
        'packages/context/src/**/*.ts',
        'packages/git/src/**/*.ts',
        'packages/protocol/src/**/*.ts',
        'packages/security/src/**/*.ts',
        'packages/shared/src/**/*.ts',
      ],
      exclude: [
        '**/*.d.ts',
        '**/*.test.ts',
        '**/*.test.tsx',
        '**/tests/**',
        '**/__tests__/**',
        '**/fixtures/**',
        '**/setupTests.ts',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
