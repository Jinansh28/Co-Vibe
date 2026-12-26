import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { childEnv, mismatch, missing, requireVar, rootDir, settingName } from '../lib/guard.ts';
import type { Manifest } from '../lib/manifest.ts';

type Vars = Record<string, string | undefined>;

const ALLOWED = new Set([
  'RUNTIME_SERVER_URL',
  'RUNTIME_PORT',
  'RUNTIME_ALLOWED_ORIGINS',
  'BASE_WORKSPACE_ROOT',
  'SANDBOX_DOCKER_IMAGE',
  'AI_PROVIDER',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'OLLAMA_BASE_URL',
  'OLLAMA_MODEL',
]);

export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

/** Checks the runtime settings. The file and the workspace folder must be outside the repository. */
export function checkRuntimeSettings(settings: Vars, manifest: Manifest) {
  const unknown = Object.keys(settings).filter((name) => !ALLOWED.has(name));
  if (unknown.length)
    throw mismatch(`The runtime file has unsupported names: ${unknown.join(', ')}`);
  const expected: Array<[string, string]> = [
    ['RUNTIME_SERVER_URL', manifest.cloudflare.workerUrl],
    ['RUNTIME_PORT', new URL(manifest.runtime.endpoint).port],
    ['RUNTIME_ALLOWED_ORIGINS', manifest.web.origin],
  ];
  for (const [name, value] of expected) {
    if (requireVar(settings, name) !== value) throw mismatch(`${name} does not match the manifest`);
  }
  requireVar(settings, 'SANDBOX_DOCKER_IMAGE');
  if (!settings.GEMINI_API_KEY && !(settings.OLLAMA_BASE_URL && settings.OLLAMA_MODEL)) {
    throw missing('Set GEMINI_API_KEY, or both OLLAMA_BASE_URL and OLLAMA_MODEL');
  }
  const workspace = requireVar(settings, 'BASE_WORKSPACE_ROOT');
  if (!path.isAbsolute(workspace) || isInside(rootDir, workspace) || isInside(workspace, rootDir)) {
    throw mismatch('BASE_WORKSPACE_ROOT must be a separate folder outside the repository');
  }
  return { ...settings, BASE_WORKSPACE_ROOT: path.resolve(workspace) } as Record<string, string>;
}

/** The runtime reads .env files near its working folder, and those could name another project. */
export function refuseNearbyEnvFiles(cwd: string, exists = fs.existsSync): void {
  for (const name of ['apps/runtime/.env', '.env', '../.env', '../../.env']) {
    if (exists(path.resolve(cwd, name))) {
      throw mismatch('Remove the .env file in or above BASE_WORKSPACE_ROOT. The runtime reads it');
    }
  }
}

export function loadRuntimeSettings(manifest: Manifest, env: Vars = process.env) {
  const setting = settingName(manifest.environment, 'RUNTIME_ENV_FILE');
  const file = path.resolve(requireVar(env, setting));
  if (isInside(rootDir, file)) throw mismatch('The runtime file must be outside the repository');
  if (!fs.existsSync(file)) throw missing(`${setting} does not exist`);
  const settings = checkRuntimeSettings(parseEnv(fs.readFileSync(file, 'utf8')), manifest);
  if (!fs.existsSync(settings.BASE_WORKSPACE_ROOT)) {
    throw missing('BASE_WORKSPACE_ROOT does not exist');
  }
  refuseNearbyEnvFiles(settings.BASE_WORKSPACE_ROOT);
  return settings;
}

/** Runs in the foreground, so the tester can type the pairing code. */
export async function startRuntime(settings: Record<string, string>, env: Vars = process.env) {
  const entry = path.join(rootDir, 'apps/runtime/dist/index.js');
  if (!fs.existsSync(entry)) throw missing('The runtime is not built. Run pnpm build first');
  const image = spawnSync('docker', ['image', 'inspect', settings.SANDBOX_DOCKER_IMAGE], {
    stdio: 'ignore',
  });
  if (image.status !== 0) throw missing('Docker or the sandbox image is not available');
  const child = spawn(process.execPath, [entry], {
    cwd: settings.BASE_WORKSPACE_ROOT,
    stdio: 'inherit',
    env: childEnv({ ...settings, NODE_ENV: 'production' }, env),
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  process.exitCode = code ?? 0;
}
