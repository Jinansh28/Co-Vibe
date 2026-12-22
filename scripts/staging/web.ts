import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  childEnv,
  GuardError,
  mismatch,
  missing,
  refuseOverride,
  requireVar,
  rootDir,
  sha256,
} from '../lib/guard.ts';
import { manifestChecksum, type StagingManifest } from '../lib/manifest.ts';

export const webDir = path.join(rootDir, 'apps/web');
export const distDir = path.join(webDir, 'dist-staging');
export const RECORD = 'covibe-build.json';

export interface BuildRecord {
  environment: 'staging';
  commit: string;
  manifest: string;
  files: string;
}

export function checkPublishableKey(key: string): string {
  if (!/^sb_publishable_[\w-]{10,}$/.test(key)) {
    throw mismatch('STAGING_SUPABASE_PUBLISHABLE_KEY must be a public sb_publishable_ key');
  }
  return key;
}

/** Everything the browser build receives. All of it becomes public JavaScript. */
export function webSettings(manifest: StagingManifest, env: Record<string, string | undefined>) {
  refuseOverride(env, 'VITE_SUPABASE_URL', manifest.supabase.url);
  refuseOverride(env, 'VITE_API_URL', manifest.cloudflare.workerUrl);
  return {
    VITE_SUPABASE_URL: manifest.supabase.url,
    VITE_SUPABASE_ANON_KEY: checkPublishableKey(
      requireVar(env, 'STAGING_SUPABASE_PUBLISHABLE_KEY')
    ),
    VITE_API_URL: manifest.cloudflare.workerUrl,
    VITE_RUNTIME_URL: manifest.runtime.endpoint,
  };
}

function listFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .map((name) => name.replaceAll('\\', '/'))
    .sort();
}

export function filesChecksum(dir: string): string {
  const lines = listFiles(dir)
    .filter((name) => name !== RECORD)
    .map((name) => `${name} ${sha256(fs.readFileSync(path.join(dir, name)))}`);
  if (!lines.length) throw missing('The staging web build is empty');
  return sha256(lines.join('\n'));
}

/** Reads the finished files, because the values given to Vite do not prove what was built. */
export function scanBuild(dir: string, manifest: StagingManifest): void {
  const text = listFiles(dir)
    .filter((name) => /\.(js|mjs|html|css|json|map)$/.test(name) && name !== RECORD)
    .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'))
    .join('\n');
  const hosts = new Set(text.match(/\b[a-z0-9]{20}\.supabase\.(?:co|in)\b/g) ?? []);
  hosts.delete(new URL(manifest.supabase.url).hostname);
  if (hosts.size) throw mismatch('The web build contains another Supabase project');
  for (const [name, value] of [
    ['Supabase', manifest.supabase.url],
    ['Worker', manifest.cloudflare.workerUrl],
    ['runtime', manifest.runtime.endpoint],
  ]) {
    if (!text.includes(value)) throw mismatch(`The web build does not use the staging ${name} URL`);
  }
  if (/\bsb_secret_[\w-]{8,}/.test(text)) throw mismatch('The web build contains a secret key');
  for (const token of text.match(/\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g) ?? []) {
    const payload = Buffer.from(token.split('.')[1], 'base64url').toString('utf8');
    if (payload.includes('service_role')) throw mismatch('The web build contains a server key');
  }
}

export function checkBuildRecord(
  record: Partial<BuildRecord> | null,
  manifest: StagingManifest,
  commit: string,
  files?: string
): void {
  if (
    record?.environment !== 'staging' ||
    record.commit !== commit ||
    record.manifest !== manifestChecksum(manifest) ||
    (files !== undefined && record.files !== files)
  ) {
    throw mismatch('The web build does not match this commit, manifest and set of files');
  }
}

export function readBuildRecord(dir = distDir): BuildRecord {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, RECORD), 'utf8'));
  } catch {
    throw missing('There is no staging web build. Run pnpm staging:web:build first');
  }
}

export function buildWeb(
  manifest: StagingManifest,
  commit: string,
  env: Record<string, string | undefined> = process.env
): void {
  const settings = webSettings(manifest, env);
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-web-env-'));
  try {
    const result = spawnSync(
      process.execPath,
      [
        path.join(webDir, 'node_modules/vite/bin/vite.js'),
        'build',
        '--config',
        'vite.staging.config.ts',
        '--mode',
        'staging',
      ],
      {
        cwd: webDir,
        stdio: 'inherit',
        env: childEnv({ ...settings, COVIBE_WEB_ENV_DIR: emptyDir, NODE_ENV: 'production' }, env),
      }
    );
    if (result.status !== 0) throw new GuardError('failed', 'The staging web build failed');
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
  scanBuild(distDir, manifest);
  const record: BuildRecord = {
    environment: 'staging',
    commit,
    manifest: manifestChecksum(manifest),
    files: filesChecksum(distDir),
  };
  fs.writeFileSync(path.join(distDir, RECORD), `${JSON.stringify(record, null, 2)}\n`);
}
