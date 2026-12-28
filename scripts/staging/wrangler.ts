import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  childEnv,
  GuardError,
  mismatch,
  missing,
  redact,
  refuseOverride,
  requireVar,
  rootDir,
} from '../lib/guard.ts';
import type { Manifest } from '../lib/manifest.ts';

export const apiDir = path.join(rootDir, 'apps/api');
export const workerConfig = ({ environment }: Pick<Manifest, 'environment'>) =>
  path.join(apiDir, `wrangler.${environment}.toml`);
export const STAGING_CONFIG = workerConfig({ environment: 'staging' });
export const REQUIRED_SECRETS = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_JWT_SECRET',
  'RUNTIME_JWT_SECRET',
];

type Vars = Record<string, string | undefined>;

/** Uses Wrangler's own parser, so this check sees the same values that Wrangler deploys. */
export async function readWranglerConfig(file = STAGING_CONFIG): Promise<Record<string, any>> {
  const entry = createRequire(path.join(apiDir, 'package.json')).resolve('wrangler');
  const module = await import(pathToFileURL(entry).href);
  const read = module.experimental_readRawConfig ?? module.default?.experimental_readRawConfig;
  if (!read) throw missing('The installed Wrangler cannot read its configuration file');
  if (!fs.existsSync(file)) throw missing('The Wrangler file is missing');
  return read({ config: file }).rawConfig;
}

/** Exact comparison. A key this function does not know is refused, including env, routes and exports. */
export function checkWranglerConfig(config: Record<string, any>, manifest: Manifest): void {
  const { cloudflare, supabase, web } = manifest;
  const expected: Record<string, unknown> = {
    name: cloudflare.workerName,
    main: 'src/index.ts',
    account_id: cloudflare.accountId,
    compatibility_date: '2024-11-06',
    compatibility_flags: ['nodejs_compat'],
    workers_dev: true,
    preview_urls: false,
    observability: { enabled: true, redact_query_string: true },
    secrets: { required: REQUIRED_SECRETS },
    vars: {
      ENVIRONMENT: manifest.environment,
      SUPABASE_URL: supabase.url,
      EXPECTED_SUPABASE_REF: supabase.projectRef,
      ALLOWED_ORIGINS: web.origin,
      FRONTEND_URL: web.origin,
      // The manifest allows only a database in ap-south-1.
      ROOM_LOCATION_HINT: 'apac',
    },
    durable_objects: {
      bindings: cloudflare.durableObjects.map((item) => ({
        name: item.binding,
        class_name: item.class,
      })),
    },
  };
  const plain = JSON.parse(JSON.stringify(config));
  delete plain.$schema;
  const problems: string[] = [];
  for (const key of Object.keys(plain)) {
    if (!(key in expected) && key !== 'migrations') problems.push(`${key} is not allowed`);
  }
  for (const [key, value] of Object.entries(expected)) {
    if (!isDeepStrictEqual(plain[key], value)) problems.push(`${key} does not match`);
  }

  const migrations: any[] = Array.isArray(plain.migrations) ? plain.migrations : [];
  if (
    !isDeepStrictEqual(
      migrations.map((item) => item.tag),
      cloudflare.migrationTags
    )
  ) {
    problems.push('migration tags do not match');
  }
  if (migrations.some((item) => 'new_classes' in item)) {
    problems.push('new_classes would create key-value storage. Use new_sqlite_classes');
  }
  const created = migrations.flatMap((item) => item.new_sqlite_classes ?? []);
  for (const { class: name } of cloudflare.durableObjects) {
    if (!created.includes(name)) problems.push(`${name} is not created with SQLite storage`);
  }
  if (problems.length)
    throw mismatch(`wrangler.${manifest.environment}.toml: ${problems.join('; ')}`);
}

export interface RunResult {
  status: number | null;
  output: string;
}
export type WranglerRunner = (args: string[]) => RunResult;

/**
 * Runs the installed Wrangler with the approved account and token only. The empty settings file
 * stops it reading a local .env, and a token is required so it never uses a stored sign-in.
 */
export function wranglerRunner(manifest: Manifest, env: Vars = process.env): WranglerRunner {
  const token = requireVar(env, 'CLOUDFLARE_API_TOKEN');
  refuseOverride(env, 'CLOUDFLARE_ACCOUNT_ID', manifest.cloudflare.accountId);
  refuseOverride(env, 'CF_PAGES_PROJECT_NAME', manifest.cloudflare.pagesProject);
  const bin = path.join(apiDir, 'node_modules/wrangler/bin/wrangler.js');
  return (args) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-wrangler-'));
    try {
      const empty = path.join(dir, 'empty.env');
      fs.writeFileSync(empty, '');
      const result = spawnSync(process.execPath, [bin, ...args, '--env-file', empty], {
        cwd: apiDir,
        encoding: 'utf8',
        env: childEnv(
          {
            CLOUDFLARE_API_TOKEN: token,
            CLOUDFLARE_ACCOUNT_ID: manifest.cloudflare.accountId,
            WRANGLER_SEND_METRICS: 'false',
          },
          env
        ),
      });
      return {
        status: result.status,
        output: redact(`${result.stdout ?? ''}${result.stderr ?? ''}`, [token]),
      };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The token must see the approved account and no other. */
export function verifyAccount(run: WranglerRunner, manifest: Manifest): void {
  const { status, output } = run(['whoami', '--json']);
  let accounts: Array<{ id?: string }> | undefined;
  try {
    accounts = JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1)).accounts;
  } catch {
    accounts = undefined;
  }
  if (status !== 0 || !Array.isArray(accounts) || !accounts.length) {
    throw missing('Cloudflare did not confirm which account this token belongs to');
  }
  if (accounts.length !== 1 || accounts[0].id !== manifest.cloudflare.accountId) {
    throw mismatch(
      `This Cloudflare token does not belong only to the ${manifest.environment} account`
    );
  }
}

export function runWrangler(run: WranglerRunner, args: string[], action: string): string {
  const { status, output } = run(args);
  console.log(output.trim());
  if (status !== 0) throw new GuardError('failed', `${action} failed`);
  return output;
}

/** Secrets for a first deployment come from a file outside the repository that the owner removes. */
export function checkSecretsFile(
  file: string,
  read = (name: string) => fs.readFileSync(name, 'utf8')
) {
  const resolved = path.resolve(file);
  if (!path.relative(rootDir, resolved).startsWith('..') && !isOtherDrive(resolved)) {
    throw mismatch('The secrets file must be outside the repository');
  }
  let values: Record<string, unknown>;
  try {
    values = JSON.parse(read(resolved));
  } catch {
    throw missing('The secrets file could not be read as JSON');
  }
  const names = Object.keys(values).sort();
  if (!isDeepStrictEqual(names, [...REQUIRED_SECRETS].sort())) {
    throw mismatch(`The secrets file must contain exactly ${REQUIRED_SECRETS.join(', ')}`);
  }
  if (Object.values(values).some((value) => typeof value !== 'string' || value.length < 32)) {
    throw mismatch('Every value in the secrets file must be a string of 32 characters or more');
  }
  if (!String(values.SUPABASE_SERVICE_ROLE_KEY).startsWith('sb_secret_')) {
    throw mismatch('SUPABASE_SERVICE_ROLE_KEY must be a new sb_secret_ key');
  }
  if (values.SUPABASE_JWT_SECRET === values.RUNTIME_JWT_SECRET) {
    throw mismatch('SUPABASE_JWT_SECRET and RUNTIME_JWT_SECRET must differ');
  }
  return resolved;
}

/** On Windows, path.relative returns an absolute path when the drives differ. */
export const isOtherDrive = (file: string) => path.isAbsolute(path.relative(rootDir, file));
