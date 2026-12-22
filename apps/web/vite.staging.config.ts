import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

// Vite reads .env.local in every mode, and that file names the development project. The staging
// build script therefore supplies an empty settings directory and passes each value explicitly.
const envDir = process.env.COVIBE_WEB_ENV_DIR;
if (!envDir) throw new Error('Use pnpm staging:web:build for the staging build');

export default mergeConfig(
  base,
  defineConfig({ envDir, build: { outDir: 'dist-staging', emptyOutDir: true } })
);
