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
  settingName,
  sha256,
} from '../lib/guard.ts';
import { manifestChecksum, type Manifest } from '../lib/manifest.ts';

export const webDir = path.join(rootDir, 'apps/web');
export const distDir = ({ environment }: Manifest) => path.join(webDir, `dist-${environment}`);
export const RECORD = 'covibe-build.json';

export interface BuildRecord {
  environment: Manifest['environment'];
  commit: string;
  manifest: string;
  files: string;
}

export function checkPublishableKey(
  key: string,
  name = 'STAGING_SUPABASE_PUBLISHABLE_KEY'
): string {
  if (!/^sb_publishable_[\w-]{10,}$/.test(key)) {
    throw mismatch(`${name} must be a public sb_publishable_ key`);
  }
  return key;
}

/** The public key of the bot check. Test keys of Cloudflare let everybody pass, so they are refused. */
function turnstileKey(env: Record<string, string | undefined>): string {
  const key = requireVar(env, 'PRODUCTION_TURNSTILE_SITE_KEY');
  if (!/^0x[\w-]{15,40}$/.test(key))
    throw mismatch('PRODUCTION_TURNSTILE_SITE_KEY must be the site key of a real Turnstile widget');
  return key;
}

/** Everything the browser build receives. All of it becomes public JavaScript. */
export function webSettings(manifest: Manifest, env: Record<string, string | undefined>) {
  const keyName = settingName(manifest.environment, 'SUPABASE_PUBLISHABLE_KEY');
  refuseOverride(env, 'VITE_SUPABASE_URL', manifest.supabase.url);
  refuseOverride(env, 'VITE_API_URL', manifest.cloudflare.workerUrl);
  return {
    VITE_SUPABASE_URL: manifest.supabase.url,
    VITE_SUPABASE_ANON_KEY: checkPublishableKey(requireVar(env, keyName), keyName),
    VITE_API_URL: manifest.cloudflare.workerUrl,
    VITE_RUNTIME_URL: manifest.runtime.endpoint,
    ...(manifest.environment === 'production' && { VITE_TURNSTILE_SITE_KEY: turnstileKey(env) }),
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
  if (!lines.length) throw missing('The web build is empty');
  return sha256(lines.join('\n'));
}

/** Reads the finished files, because the values given to Vite do not prove what was built. */
export function scanBuild(dir: string, manifest: Manifest): void {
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
    if (!text.includes(value))
      throw mismatch(`The web build does not use the ${manifest.environment} ${name} URL`);
  }
  if (
    manifest.environment === 'production' &&
    /-staging\.[\w.-]*(?:workers|pages)\.dev/.test(text)
  ) {
    throw mismatch('The web build contains an address of staging');
  }
  if (/\bsb_secret_[\w-]{8,}/.test(text)) throw mismatch('The web build contains a secret key');
  for (const token of text.match(/\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g) ?? []) {
    const payload = Buffer.from(token.split('.')[1], 'base64url').toString('utf8');
    if (payload.includes('service_role')) throw mismatch('The web build contains a server key');
  }
}

export function checkBuildRecord(
  record: Partial<BuildRecord> | null,
  manifest: Manifest,
  commit: string,
  files?: string
): void {
  if (
    record?.environment !== manifest.environment ||
    record.commit !== commit ||
    record.manifest !== manifestChecksum(manifest) ||
    (files !== undefined && record.files !== files)
  ) {
    throw mismatch('The web build does not match this commit, manifest and set of files');
  }
}

export function readBuildRecord(manifest: Manifest, dir = distDir(manifest)): BuildRecord {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, RECORD), 'utf8'));
  } catch {
    throw missing(
      `There is no ${manifest.environment} web build. Run pnpm ${manifest.environment}:web:build first`
    );
  }
}

export function buildWeb(
  manifest: Manifest,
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
        manifest.environment,
        '--outDir',
        path.basename(distDir(manifest)),
      ],
      {
        cwd: webDir,
        stdio: 'inherit',
        env: childEnv({ ...settings, COVIBE_WEB_ENV_DIR: emptyDir, NODE_ENV: 'production' }, env),
      }
    );
    if (result.status !== 0) throw new GuardError('failed', 'The web build failed');
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
  const dir = distDir(manifest);
  scanBuild(dir, manifest);
  const record: BuildRecord = {
    environment: manifest.environment,
    commit,
    manifest: manifestChecksum(manifest),
    files: filesChecksum(dir),
  };
  fs.writeFileSync(path.join(dir, RECORD), `${JSON.stringify(record, null, 2)}\n`);
}
