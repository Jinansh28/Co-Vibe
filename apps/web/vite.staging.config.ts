import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

// For staging and production. Vite reads .env.local in every mode, and that file names the
// development project. The build script therefore supplies an empty settings directory and passes
// each value explicitly.
const envDir = process.env.COVIBE_WEB_ENV_DIR;
if (!envDir) throw new Error('Use pnpm staging:web:build or pnpm production:web:build');

export default mergeConfig(
  base,
  defineConfig({ envDir, build: { outDir: 'dist-staging', emptyOutDir: true } })
);
