import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  childEnv,
  confirmTarget,
  EXIT,
  GuardError,
  redact,
  rootDir,
  selectEnvironment,
} from './lib/guard';
import { loadManifest, manifestChecksum, parseManifest } from './lib/manifest';
import { hostedRequested, hostedTarget, resolveBaseURL } from '../tests/e2e/hostedTarget';
import { commands } from './staging';
import { resolveStagingDatabase } from './staging/database';
import { LOAD_PLANS, loadTarget } from './staging/load';
import { testEmail } from './staging/testResources';
import { checkRuntimeSettings, refuseNearbyEnvFiles } from './staging/runtime';
import {
  checkDeployedWeb,
  checkPrerequisites,
  checkSandboxImage,
  checkWorkerHealth,
  hostedSettings,
  HOSTED_TESTS,
  measurements,
  SANDBOX_IMAGE,
  summarize,
} from './staging/tests';
import { checkBuildRecord, filesChecksum, scanBuild, webSettings } from './staging/web';
import {
  checkSecretsFile,
  checkWranglerConfig,
  readWranglerConfig,
  STAGING_CONFIG,
  verifyAccount,
  wranglerRunner,
} from './staging/wrangler';

// Synthetic values. None of them belongs to a real project or account.
const REF = 'abcdefghijklmnopqrst';
const OTHER_REF = 'zyxwvutsrqponmlkjihg';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const PUBLISHABLE = 'sb_publishable_fixture_0123456789';
const SECRET = 'sb_secret_fixture_0123456789';

function fixture() {
  const input = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'config/staging.manifest.json'), 'utf8')
  );
  input.supabase.projectRef = REF;
  input.supabase.url = `https://${REF}.supabase.co`;
  input.supabase.poolerHost = 'aws-1-ap-south-1.pooler.supabase.com';
  input.cloudflare.accountId = ACCOUNT;
  input.cloudflare.workerUrl = 'https://co-vibe-api-staging.fixture.workers.dev';
  input.web.origin = 'https://co-vibe-web-staging.pages.dev';
  input.web.allowedOrigins = [input.web.origin];
  return input;
}
const manifest = parseManifest(fixture());

function exitCode(run: () => unknown): number | undefined {
  try {
    run();
  } catch (err) {
    if (err instanceof GuardError) return err.exitCode;
    throw err;
  }
  return undefined;
}
async function exitCodeOf(promise: Promise<unknown>): Promise<number | undefined> {
  return promise.then(
    () => undefined,
    (err) => (err instanceof GuardError ? err.exitCode : Promise.reject(err))
  );
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-guard-test-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('environment selection', () => {
  it('has no default and always refuses production', () => {
    expect(exitCode(() => selectEnvironment([], ['staging']))).toBe(EXIT.missing);
    expect(exitCode(() => selectEnvironment(['--target='], ['staging']))).toBe(EXIT.missing);
    for (const target of ['production', 'development', 'Staging', 'prod']) {
      expect(exitCode(() => selectEnvironment([`--target=${target}`], ['staging']))).toBe(
        EXIT.mismatch
      );
    }
    expect(selectEnvironment(['--target=staging'], ['staging'])).toBe('staging');
  });

  it('does not accept a target twice', () => {
    expect(
      exitCode(() => selectEnvironment(['--target=staging', '--target=production'], ['staging']))
    ).toBe(EXIT.mismatch);
  });
});

describe('staging manifest', () => {
  it.each([
    'supabase.projectRef',
    'supabase.url',
    'supabase.poolerHost',
    'cloudflare.accountId',
    'cloudflare.workerUrl',
    'web.origin',
    'web.allowedOrigins',
  ])('refuses a manifest where only %s is not set, and names it', (name) => {
    const [group, key] = name.split('.');
    const input = fixture();
    input[group][key] = null;
    expect(() => parseManifest(input)).toThrow(new RegExp(`Not set: ${name}$`));
    expect(exitCode(() => parseManifest(input))).toBe(EXIT.missing);
  });

  it('refuses the committed file until every resource exists', () => {
    const { supabase, cloudflare, web } = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'config/staging.manifest.json'), 'utf8')
    );
    const values = [supabase, cloudflare, web].flatMap((group) => Object.values(group));
    const incomplete = values.some((value: any) => value === null || value.length === 0);
    expect(exitCode(() => loadManifest())).toBe(incomplete ? EXIT.missing : undefined);
  });

  it('refuses a missing or unreadable file', () => {
    expect(exitCode(() => loadManifest(path.join(dir, 'none.json')))).toBe(EXIT.missing);
    fs.writeFileSync(path.join(dir, 'bad.json'), '{');
    expect(exitCode(() => loadManifest(path.join(dir, 'bad.json')))).toBe(EXIT.mismatch);
  });

  it.each([
    ['environment', (m: any) => (m.environment = 'production')],
    ['project and URL', (m: any) => (m.supabase.projectRef = OTHER_REF)],
    ['region', (m: any) => (m.supabase.region = 'us-east-1')],
    ['pooler region', (m: any) => (m.supabase.poolerHost = 'aws-1-us-east-1.pooler.supabase.com')],
    ['account ID', (m: any) => (m.cloudflare.accountId = 'NOT_CREATED')],
    ['production Worker name', (m: any) => (m.cloudflare.workerName = 'co-vibe-api')],
    ['production Pages name', (m: any) => (m.cloudflare.pagesProject = 'co-vibe-web')],
    ['Worker address', (m: any) => (m.cloudflare.workerUrl = 'https://co-vibe-api.x.workers.dev')],
    ['storage type', (m: any) => (m.cloudflare.durableObjects[0].storage = 'kv')],
    ['migration tag', (m: any) => (m.cloudflare.migrationTags = ['v1'])],
    ['extra origin', (m: any) => m.web.allowedOrigins.push('http://localhost:5173')],
    ['origin with a path', (m: any) => (m.web.origin += '/app')],
    ['development runtime port', (m: any) => (m.runtime.endpoint = 'http://127.0.0.1:7890')],
    ['remote runtime', (m: any) => (m.runtime.endpoint = 'http://10.0.0.5:7891')],
    ['unknown key', (m: any) => (m.supabase.serviceRoleKey = 'x')],
  ])('refuses a wrong %s', (_name, change) => {
    const input = fixture();
    change(input);
    expect(exitCode(() => parseManifest(input))).toBe(EXIT.mismatch);
  });

  it('contains no secret', () => {
    const text = fs.readFileSync(path.join(rootDir, 'config/staging.manifest.json'), 'utf8');
    expect(redact(text)).toBe(text);
  });
});

describe('staging Worker configuration', () => {
  const filled = async () => {
    let text = fs.readFileSync(STAGING_CONFIG, 'utf8');
    for (const [key, value] of Object.entries({
      account_id: ACCOUNT,
      SUPABASE_URL: manifest.supabase.url,
      EXPECTED_SUPABASE_REF: REF,
      ALLOWED_ORIGINS: manifest.web.origin,
      FRONTEND_URL: manifest.web.origin,
    })) {
      const line = new RegExp(`^${key} = ".*"$`, 'm');
      expect(text, key).toMatch(line);
      text = text.replace(line, `${key} = "${value}"`);
    }
    const file = path.join(dir, 'wrangler.toml');
    fs.writeFileSync(file, text);
    return readWranglerConfig(file);
  };

  it('accepts only an exact match', async () => {
    expect(() => checkWranglerConfig({}, manifest)).toThrow(GuardError);
    const config = await filled();
    expect(() => checkWranglerConfig(config, manifest)).not.toThrow();
  });

  it('matches the committed manifest, and refuses another project and the production file', async () => {
    const committed = await readWranglerConfig();
    expect(() => checkWranglerConfig(committed, loadManifest())).not.toThrow();
    expect(() => checkWranglerConfig(committed, manifest)).toThrow(/account_id does not match/);
    const production = await readWranglerConfig(path.join(rootDir, 'apps/api/wrangler.toml'));
    expect(() => checkWranglerConfig(production, manifest)).toThrow(/name does not match/);
  });

  it.each([
    ['Worker name', (c: any) => (c.name = 'co-vibe-api'), /name does not match/],
    ['account', (c: any) => (c.account_id = 'f'.repeat(32)), /account_id does not match/],
    [
      'Supabase project',
      (c: any) => (c.vars.SUPABASE_URL = `https://${OTHER_REF}.supabase.co`),
      /vars does not match/,
    ],
    ['environment', (c: any) => (c.vars.ENVIRONMENT = 'production'), /vars does not match/],
    ['secret in a variable', (c: any) => (c.vars.RUNTIME_JWT_SECRET = 'x'), /vars does not match/],
    ['environment section', (c: any) => (c.env = { production: {} }), /env is not allowed/],
    ['route', (c: any) => (c.routes = ['example.com/*']), /routes is not allowed/],
    [
      'key-value storage',
      (c: any) => (c.migrations = [{ tag: 'staging-v1', new_classes: ['WorkspaceRoom'] }]),
      /new_classes would create key-value storage/,
    ],
    ['migration tag', (c: any) => (c.migrations[0].tag = 'v1'), /migration tags do not match/],
    [
      'binding to another Worker',
      (c: any) => (c.durable_objects.bindings[0].script_name = 'co-vibe-api'),
      /durable_objects does not match/,
    ],
  ])('refuses a wrong %s', async (_name, change, message) => {
    const config = structuredClone(await filled());
    change(config);
    expect(() => checkWranglerConfig(config, manifest)).toThrow(message);
  });

  it('needs a token for the staging account only', () => {
    const answer =
      (accounts: unknown, status = 0) =>
      () => ({
        status,
        output: `notice\n${JSON.stringify({ accounts })}\n`,
      });
    const code = (run: any) => exitCode(() => verifyAccount(run, manifest));
    expect(code(answer([{ id: ACCOUNT }]))).toBeUndefined();
    expect(code(answer([{ id: 'f'.repeat(32) }]))).toBe(EXIT.mismatch);
    expect(code(answer([{ id: ACCOUNT }, { id: 'f'.repeat(32) }]))).toBe(EXIT.mismatch);
    expect(code(answer([]))).toBe(EXIT.missing);
    expect(code(answer([{ id: ACCOUNT }], 1))).toBe(EXIT.missing);
    expect(code(() => ({ status: 1, output: 'not signed in' }))).toBe(EXIT.missing);
  });

  it('never uses a stored sign-in or another account', () => {
    expect(exitCode(() => wranglerRunner(manifest, {}))).toBe(EXIT.missing);
    const env = { CLOUDFLARE_API_TOKEN: 'fixture-token', CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32) };
    expect(exitCode(() => wranglerRunner(manifest, env))).toBe(EXIT.mismatch);
    expect(
      exitCode(() =>
        wranglerRunner(manifest, {
          CLOUDFLARE_API_TOKEN: 'fixture-token',
          CF_PAGES_PROJECT_NAME: 'co-vibe-web',
        })
      )
    ).toBe(EXIT.mismatch);
  });

  it('accepts a secrets file only outside the repository with exactly the required names', () => {
    const good = {
      SUPABASE_SERVICE_ROLE_KEY: `${SECRET}_padding_padding`,
      SUPABASE_JWT_SECRET: 'a'.repeat(40),
      RUNTIME_JWT_SECRET: 'b'.repeat(40),
    };
    const file = path.join(dir, 'secrets.json');
    const code = (values: object, name = file) =>
      exitCode(() => checkSecretsFile(name, () => JSON.stringify(values)));
    expect(code(good)).toBeUndefined();
    expect(code(good, path.join(rootDir, 'secrets.json'))).toBe(EXIT.mismatch);
    expect(code({ ...good, EXTRA: 'x'.repeat(40) })).toBe(EXIT.mismatch);
    expect(code({ ...good, RUNTIME_JWT_SECRET: good.SUPABASE_JWT_SECRET })).toBe(EXIT.mismatch);
    expect(code({ ...good, SUPABASE_SERVICE_ROLE_KEY: 'e'.repeat(40) })).toBe(EXIT.mismatch);
  });
});

describe('staging web build', () => {
  const env = { STAGING_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE };
  const good = [
    manifest.supabase.url,
    manifest.cloudflare.workerUrl,
    manifest.runtime.endpoint,
  ].join(' ');
  const scan = (text: string) => {
    fs.writeFileSync(path.join(dir, 'app.js'), text);
    return exitCode(() => scanBuild(dir, manifest));
  };

  it('takes addresses from the manifest and needs a public key', () => {
    expect(webSettings(manifest, env)).toEqual({
      VITE_SUPABASE_URL: manifest.supabase.url,
      VITE_SUPABASE_ANON_KEY: PUBLISHABLE,
      VITE_API_URL: manifest.cloudflare.workerUrl,
      VITE_RUNTIME_URL: manifest.runtime.endpoint,
    });
    expect(exitCode(() => webSettings(manifest, {}))).toBe(EXIT.missing);
    expect(
      exitCode(() => webSettings(manifest, { STAGING_SUPABASE_PUBLISHABLE_KEY: SECRET }))
    ).toBe(EXIT.mismatch);
    expect(
      exitCode(() =>
        webSettings(manifest, { ...env, VITE_SUPABASE_URL: `https://${OTHER_REF}.supabase.co` })
      )
    ).toBe(EXIT.mismatch);
  });

  it('refuses finished files that name another project or hold a server key', () => {
    expect(scan(good)).toBeUndefined();
    expect(scan(`${good} https://${OTHER_REF}.supabase.co`)).toBe(EXIT.mismatch);
    expect(scan(good.replace(manifest.cloudflare.workerUrl, 'http://localhost:8787'))).toBe(
      EXIT.mismatch
    );
    expect(scan(`${good} ${SECRET}`)).toBe(EXIT.mismatch);
    const payload = Buffer.from('{"role":"service_role"}').toString('base64url');
    expect(scan(`${good} eyJhbGciOiJIUzI1NiJ9.${payload}.signature`)).toBe(EXIT.mismatch);
  });

  it('refuses a build from another commit, manifest or set of files', () => {
    fs.writeFileSync(path.join(dir, 'app.js'), good);
    const files = filesChecksum(dir);
    const record = {
      environment: 'staging' as const,
      commit: 'c1',
      manifest: manifestChecksum(manifest),
      files,
    };
    const code = (value: any, commit = 'c1', sum = files) =>
      exitCode(() => checkBuildRecord(value, manifest, commit, sum));
    expect(code(record)).toBeUndefined();
    expect(code(record, 'c2')).toBe(EXIT.mismatch);
    expect(code({ ...record, manifest: 'other' })).toBe(EXIT.mismatch);
    expect(code({ ...record, environment: 'production' })).toBe(EXIT.mismatch);
    expect(code(null)).toBe(EXIT.mismatch);
    fs.writeFileSync(path.join(dir, 'app.js'), `${good} changed`);
    expect(code(record, 'c1', filesChecksum(dir))).toBe(EXIT.mismatch);
  });
});

describe('staging database target', () => {
  const url = (host: string, user: string, rest = ':5432/postgres') =>
    `postgresql://${user}:fixture@${host}${rest}`;
  const code = (value?: string, extra = {}) =>
    exitCode(() => resolveStagingDatabase(manifest, { STAGING_DATABASE_URL: value, ...extra }));
  const pooler = manifest.supabase.poolerHost;

  it('accepts the staging project through either address', () => {
    expect(code(url(pooler, `postgres.${REF}`))).toBeUndefined();
    expect(code(url(`db.${REF}.supabase.co`, 'postgres'))).toBeUndefined();
  });

  it.each([
    ['another project', url(`db.${OTHER_REF}.supabase.co`, 'postgres')],
    ['another pooler user', url(pooler, `postgres.${OTHER_REF}`)],
    ['another pooler', url('aws-1-us-east-1.pooler.supabase.com', `postgres.${REF}`)],
    ['the transaction pooler', url(pooler, `postgres.${REF}`, ':6543/postgres')],
    ['a local database', url('127.0.0.1', 'postgres')],
    ['a lookalike host', url(`db.${REF}.supabase.co.example.com`, 'postgres')],
    ['a host override', url(pooler, `postgres.${REF}`, ':5432/postgres?host=example.com')],
  ])('refuses %s', (_name, value) => {
    expect(code(value)).toBe(EXIT.mismatch);
  });

  it('never falls back to another variable', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fallback = url(`db.${REF}.supabase.co`, 'postgres');
    expect(code(undefined, { DATABASE_URL: fallback, POSTGRES_URL: fallback })).toBe(EXIT.missing);
  });
});

describe('staging runtime', () => {
  const settings = () => ({
    RUNTIME_SERVER_URL: manifest.cloudflare.workerUrl,
    RUNTIME_PORT: '7891',
    RUNTIME_ALLOWED_ORIGINS: manifest.web.origin,
    BASE_WORKSPACE_ROOT: dir,
    SANDBOX_DOCKER_IMAGE: 'co-vibe-sandbox',
    GEMINI_API_KEY: 'fixture-key',
  });

  it('accepts only the staging Worker, port, origin and a separate folder', () => {
    const code = (change: Record<string, string | undefined>) =>
      exitCode(() => checkRuntimeSettings({ ...settings(), ...change }, manifest));
    expect(code({})).toBeUndefined();
    expect(code({ RUNTIME_SERVER_URL: 'http://localhost:8787' })).toBe(EXIT.mismatch);
    expect(code({ RUNTIME_PORT: '7890' })).toBe(EXIT.mismatch);
    expect(code({ RUNTIME_ALLOWED_ORIGINS: 'http://localhost:5173' })).toBe(EXIT.mismatch);
    expect(code({ WORKER_WS_URL: 'ws://localhost:8787' })).toBe(EXIT.mismatch);
    expect(code({ BASE_WORKSPACE_ROOT: path.join(rootDir, '.workspaces') })).toBe(EXIT.mismatch);
    expect(code({ BASE_WORKSPACE_ROOT: path.dirname(rootDir) })).toBe(EXIT.mismatch);
    expect(code({ BASE_WORKSPACE_ROOT: undefined })).toBe(EXIT.missing);
    expect(code({ GEMINI_API_KEY: undefined })).toBe(EXIT.missing);
  });

  it('refuses a .env file that the runtime would also read', () => {
    expect(exitCode(() => refuseNearbyEnvFiles(dir, () => false))).toBeUndefined();
    expect(
      exitCode(() => refuseNearbyEnvFiles(dir, (f) => f === path.resolve(dir, '../.env')))
    ).toBe(EXIT.mismatch);
  });
});

describe('hosted tests', () => {
  const env = {
    STAGING_SUPABASE_SECRET_KEY: SECRET,
    STAGING_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
    STAGING_GEMINI_API_KEY: 'fixture-key',
  };
  const answer = (body: unknown) => vi.fn(async () => Response.json(body)) as any;

  it('treats every missing setting as a failure', () => {
    expect(hostedSettings(manifest, env).E2E_BASE_URL).toBe(manifest.web.origin);
    for (const name of Object.keys(env)) {
      expect(exitCode(() => hostedSettings(manifest, { ...env, [name]: '' }))).toBe(EXIT.missing);
    }
  });

  it('uses exactly the approved sandbox image', () => {
    // The tag is the one that CI tests and the runtime uses. The digest is from gate 0.
    const manager = path.join(rootDir, 'apps/runtime/src/docker/DockerManager.ts');
    const [, image] = fs.readFileSync(manager, 'utf8').match(/DEFAULT_SANDBOX_IMAGE = '([^']+)'/)!;
    const report = fs.readFileSync(path.join(rootDir, 'docs/staging/gate-0-report.md'), 'utf8');
    const [name, digest] = SANDBOX_IMAGE.split('@');
    expect(name).toBe(image);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(report).toContain(digest);

    expect(hostedSettings(manifest, env).SANDBOX_DOCKER_IMAGE).toBe(SANDBOX_IMAGE);
    for (const other of ['co-vibe-sandbox:latest', image]) {
      expect(
        exitCode(() => hostedSettings(manifest, { ...env, SANDBOX_DOCKER_IMAGE: other })),
        other
      ).toBe(EXIT.mismatch);
    }
  });

  it('refuses a missing Docker, a missing image and another digest', () => {
    const digest = SANDBOX_IMAGE.split('@')[1];
    const code = (status: number | null, stdout: string) => {
      const inspect = vi.fn(() => ({ status, stdout }));
      const result = exitCode(() => checkSandboxImage(inspect));
      expect(inspect).toHaveBeenCalledWith(SANDBOX_IMAGE);
      return result;
    };
    expect(code(0, `["node@${digest}"]\n`)).toBeUndefined();
    expect(code(null, '')).toBe(EXIT.missing);
    expect(code(1, '')).toBe(EXIT.missing);
    for (const bad of ['', 'null', '[]', 'not json', `["node@sha256:${'0'.repeat(64)}"]`]) {
      expect(code(0, bad), bad).toBe(EXIT.mismatch);
    }
    expect(code(0, `["other@${digest}"]`)).toBe(EXIT.mismatch);
  });

  it('stops before the tests if anything on this computer is missing', async () => {
    const image = () => ({
      status: 0,
      stdout: JSON.stringify([`node@${SANDBOX_IMAGE.split('@')[1]}`]),
    });
    const browser = vi.fn(async () => {});
    const holder = net.createServer();
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
    const { port } = holder.address() as net.AddressInfo;
    const target = { ...manifest, runtime: { endpoint: `http://127.0.0.1:${port}` } };
    const code = (change = {}) =>
      exitCodeOf(checkPrerequisites(target, { image, browser, ...change }));

    // A runtime that still runs would answer instead of the runtime of the tests.
    expect(await code()).toBe(EXIT.missing);
    await new Promise((resolve) => holder.close(resolve));
    expect(await code()).toBeUndefined();
    expect(browser).toHaveBeenCalled();
    expect(await code({ image: () => ({ status: 1, stdout: '' }) })).toBe(EXIT.missing);
    expect(await code({ browser: () => Promise.reject(new Error('no browser')) })).toBe(
      EXIT.missing
    );
  });

  it('refuses a Worker that does not identify itself as healthy staging', async () => {
    const good = { status: 'ok', environment: 'staging', commit: 'c1' };
    const code = (body: unknown) => exitCodeOf(checkWorkerHealth(manifest, 'c1', answer(body)));
    expect(await code(good)).toBeUndefined();
    expect(await code({ status: 'ok' })).toBe(EXIT.mismatch);
    expect(await code({ ...good, environment: 'development' })).toBe(EXIT.mismatch);
    expect(await code({ ...good, environment: 'production' })).toBe(EXIT.mismatch);
    expect(await code({ ...good, commit: 'c2' })).toBe(EXIT.mismatch);
    expect(await code({ ...good, status: 'degraded' })).toBe(EXIT.failed);
    const offline = vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) as any;
    expect(await exitCodeOf(checkWorkerHealth(manifest, 'c1', offline))).toBe(EXIT.missing);
    expect(await exitCodeOf(checkDeployedWeb(manifest, 'c1', answer({})))).toBe(EXIT.mismatch);
  });

  it('does not count skipped, failed, retried or absent tests as a pass', () => {
    const report = (statuses: string[][]) => ({
      suites: [
        {
          suites: [
            {
              specs: statuses.map((results, index) => ({
                title: `case ${index}`,
                tests: [
                  {
                    results: results.map((status) => ({
                      status,
                      duration: 1200,
                      error: { message: 'token eyJa.b.c for person@example.invalid' },
                    })),
                  },
                ],
              })),
            },
          ],
        },
      ],
    });
    const all = Array.from({ length: HOSTED_TESTS }, () => ['passed']);
    const good = summarize(report(all), 'c1');
    expect(good.passed).toBe(true);
    expect(JSON.stringify(good)).not.toMatch(/eyJ|example\.invalid/);
    expect(summarize(report(all.slice(1)), 'c1').passed).toBe(false);
    for (const bad of [['skipped'], ['failed'], ['failed', 'passed'], []]) {
      expect(summarize(report([...all.slice(1), bad]), 'c1').passed).toBe(false);
    }
    expect(summarize(null, 'c1').passed).toBe(false);
  });

  it('keeps the reason of a failed pairing, and no other text of a failed test', () => {
    const text = [
      'HOSTED_PAIRING_FAILED: HTTP 401, clock_behind_31s',
      'HOSTED_PAIRING_FAILED: Bearer abc.def eyJa.b.c person@example.invalid',
      'Pairing failed (worker_401) with code 482913',
    ].join('\n');
    const result = { status: 'failed', stdout: [{ text }], error: { message: 'code 482913' } };
    const failed = { suites: [{ specs: [{ title: 'pairing', tests: [{ results: [result] }] }] }] };
    const lines = measurements(failed);
    expect(lines[0]).toBe('HOSTED_PAIRING_FAILED: HTTP 401, clock_behind_31s');
    expect(lines).toHaveLength(2);
    expect(lines.join()).not.toMatch(/482913|abc\.def|eyJ|example\.invalid/);
  });
});

describe('browser tests', () => {
  const load = () => manifest;
  const settings = {
    COVIBE_HOSTED_TARGET: 'staging',
    E2E_BASE_URL: manifest.web.origin,
    STAGING_SUPABASE_SECRET_KEY: SECRET,
    STAGING_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
    STAGING_GEMINI_API_KEY: 'fixture-model-key',
  };

  it('opens this computer or the staging site only', () => {
    expect(resolveBaseURL({}, load)).toBe('http://localhost:5173');
    expect(resolveBaseURL({ E2E_BASE_URL: 'http://127.0.0.1:4173' }, load)).toBe(
      'http://127.0.0.1:4173'
    );
    expect(resolveBaseURL(settings, load)).toBe(manifest.web.origin);
    for (const url of [
      'https://co-vibe.pages.dev',
      'https://localhost.example.com',
      'http://127.0.0.1.example.com',
      manifest.web.origin + '/other',
      'not-a-url',
    ]) {
      expect(
        exitCode(() => resolveBaseURL({ ...settings, E2E_BASE_URL: url }, load)),
        url
      ).toBe(EXIT.mismatch);
    }
    expect(exitCode(() => resolveBaseURL({ E2E_BASE_URL: manifest.web.origin }, load))).toBe(
      EXIT.missing
    );
  });

  it('skips hosted tests only if nobody asked for them', () => {
    expect(hostedRequested({})).toBe(false);
    expect(hostedRequested({ COVIBE_HOSTED_RELEASE: '1' })).toBe(true);
    for (const partly of [
      { COVIBE_HOSTED_RELEASE: 'true' },
      { COVIBE_HOSTED_RELEASE: '0' },
      { COVIBE_HOSTED_TARGET: 'staging' },
    ]) {
      expect(
        exitCode(() => hostedRequested(partly)),
        JSON.stringify(partly)
      ).toBe(EXIT.missing);
    }
    // No hosted test has its own rule for this.
    const folder = path.join(rootDir, 'tests/e2e');
    const hosted = fs.readdirSync(folder).filter((name) => /^hosted.*\.ts$/.test(name));
    for (const name of hosted.filter((item) => item !== 'hostedTarget.ts')) {
      const text = fs.readFileSync(path.join(folder, name), 'utf8');
      expect(text, name).not.toContain('COVIBE_HOSTED_RELEASE');
      expect(text, name).not.toContain('co-vibe-sandbox');
    }
  });

  it('refuses an unidentified project before it can create an account', () => {
    expect(hostedTarget(settings, load)).toMatchObject({
      supabase: `https://${REF}.supabase.co`,
      api: manifest.cloudflare.workerUrl,
    });
    expect(hostedTarget(settings, load)).toMatchObject({
      web: manifest.web.origin,
      sandboxImage: SANDBOX_IMAGE,
      identities: manifest.testIdentities,
    });
    expect(testEmail(manifest.testIdentities, '1', 'A')).toBe('covibe-staging-1-a@example.invalid');
    // An address in the environment is ignored. Only the manifest names the project.
    expect(
      hostedTarget({ ...settings, SUPABASE_URL: `https://${OTHER_REF}.supabase.co` }, load).supabase
    ).toBe(`https://${REF}.supabase.co`);

    // A manifest that names no project stops the tests, whatever the environment says.
    const unidentified = fixture();
    unidentified.supabase.projectRef = null;
    expect(exitCode(() => hostedTarget(settings, () => parseManifest(unidentified)))).toBe(
      EXIT.missing
    );
    expect(exitCode(() => hostedTarget({ ...settings, COVIBE_HOSTED_TARGET: '1' }, load))).toBe(
      EXIT.mismatch
    );
    expect(
      exitCode(() => hostedTarget({ ...settings, STAGING_SUPABASE_SECRET_KEY: 'eyJ.a.b' }, load))
    ).toBe(EXIT.mismatch);
    for (const name of Object.keys(settings)) {
      expect(
        exitCode(() => hostedTarget({ ...settings, [name]: undefined }, load)),
        name
      ).toBe(EXIT.missing);
    }
  });
});

describe('GitHub workflows', () => {
  const read = (name: string) =>
    fs.readFileSync(path.join(rootDir, '.github/workflows', name), 'utf8');

  it('gives no secret to code from pushes and pull requests', () => {
    const ci = read('ci.yml');
    expect(ci).not.toMatch(/secrets\.|vars\.|environment:|staging:(?!check)|test:e2e/);
    expect(ci).toMatch(/^permissions:\n {2}contents: read\n/m);
  });

  it('tests the sandbox with the default image of the runtime, and never skips that', () => {
    const manager = path.join(rootDir, 'apps/runtime/src/docker/DockerManager.ts');
    const [, image] = fs.readFileSync(manager, 'utf8').match(/DEFAULT_SANDBOX_IMAGE = '([^']+)'/)!;
    const ci = read('ci.yml');
    expect(ci).toContain(`run: docker pull ${image}\n`);
    expect(ci).toContain("COVIBE_REQUIRE_DOCKER: '1'");
    expect(ci.indexOf('docker pull')).toBeLessThan(ci.indexOf('test:coverage'));
  });

  it('gives the hosted tests the approved sandbox image', () => {
    const staging = read('staging.yml');
    expect(staging).toContain(`run: docker pull ${SANDBOX_IMAGE}\n`);
    expect(staging).not.toContain('docker:build-sandbox');
    expect(staging.indexOf('docker pull')).toBeLessThan(staging.indexOf('run staging:test'));
  });

  it('starts staging by hand, in the protected environment, with pinned actions', () => {
    const staging = read('staging.yml');
    const triggers = staging.slice(staging.indexOf('\non:'), staging.indexOf('\npermissions:'));
    expect(triggers).toContain('workflow_dispatch:');
    expect(triggers).not.toMatch(/\b(push|pull_request|pull_request_target|schedule):/);
    expect(staging).toMatch(/^permissions:\n {2}contents: read\n/m);

    for (const [, action] of staging.matchAll(/uses: (\S+)/g)) {
      expect(action).toMatch(/@[0-9a-f]{40}$/);
    }
    const jobs = staging
      .slice(staging.indexOf('\njobs:'))
      .split(/\n(?= {2}[\w-]+:\n)/)
      .slice(1);
    expect(jobs).toHaveLength(5);
    for (const job of jobs) {
      expect(job).toContain('timeout-minutes:');
      if (job.includes('secrets.')) expect(job).toContain('environment: staging');
    }
  });

  it('puts no input or secret in a shell command, and uploads only the summary', () => {
    const staging = read('staging.yml');
    for (const line of staging.split('\n').filter((item) => item.includes('${{'))) {
      expect(line).toMatch(/^\s+(?:[A-Z_]+|if|group|name): /);
    }
    const uploads = staging.split('\n').filter((line) => /^\s+path:/.test(line));
    expect(uploads.map((line) => line.trim())).toEqual(['path: staging-results/summary.json']);
  });
});

describe('confirmation and output', () => {
  it('needs the exact name from a person or the workflow input', async () => {
    const ask = (answer: string) => async () => answer;
    const code = (deps: object) => exitCodeOf(confirmTarget('co-vibe-api-staging', deps));
    expect(await code({ env: {}, isTTY: true, ask: ask('co-vibe-api-staging') })).toBeUndefined();
    expect(await code({ env: {}, isTTY: true, ask: ask('y') })).toBe(EXIT.unconfirmed);
    expect(await code({ env: {}, isTTY: false })).toBe(EXIT.unconfirmed);
    // CONFIRM is a workflow input. Setting it in a local shell must not skip the question.
    expect(await code({ env: { CONFIRM: 'co-vibe-api-staging' }, isTTY: false })).toBe(
      EXIT.unconfirmed
    );
    const ci = { GITHUB_ACTIONS: 'true' };
    expect(await code({ env: { ...ci, CONFIRM: 'co-vibe-api-staging' } })).toBeUndefined();
    expect(await code({ env: { ...ci, CONFIRM: 'co-vibe-api' } })).toBe(EXIT.unconfirmed);
    expect(await code({ env: ci })).toBe(EXIT.unconfirmed);
  });

  it('removes credentials and addresses from output', () => {
    const text = [
      'postgresql://postgres:hunter2@db.example.com:5432/postgres',
      'eyJhbGciOi.eyJzdWIi.c2ln',
      SECRET,
      PUBLISHABLE,
      'Authorization: Bearer abc.def',
      'wss://host/room?token=abcdef&x=1',
      'covibe-staging-1-A@example.invalid',
      'plain-secret-value',
    ].join('\n');
    const result = redact(text, ['plain-secret-value']);
    for (const secret of [
      'hunter2',
      'eyJ',
      'sb_secret_f',
      'sb_publishable_f',
      'abc.def',
      'token=abc',
      '@example.invalid',
      'plain-secret',
    ]) {
      expect(result).not.toContain(secret);
    }
  });

  it('gives child processes none of the caller settings', () => {
    const env = childEnv(
      { VITE_API_URL: 'x' },
      { PATH: 'p', DATABASE_URL: 'd', VITE_SUPABASE_URL: 'v', CLOUDFLARE_API_TOKEN: 't' }
    );
    expect(env).toEqual({ PATH: 'p', VITE_API_URL: 'x' });
  });
});

describe('load test', () => {
  const env = {
    STAGING_SUPABASE_SECRET_KEY: SECRET,
    STAGING_SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE,
  };

  it('takes every address from the manifest, and needs both keys', () => {
    const manifest = loadManifest();
    expect(loadTarget(manifest, env)).toMatchObject({
      evidence: 'HOSTED',
      api: manifest.cloudflare.workerUrl,
      supabase: manifest.supabase.url,
      projectRef: manifest.supabase.projectRef,
    });
    for (const name of Object.keys(env))
      expect(() => loadTarget(manifest, { ...env, [name]: undefined })).toThrow(name);
    const swapped = { ...env, STAGING_SUPABASE_PUBLISHABLE_KEY: env.STAGING_SUPABASE_SECRET_KEY };
    expect(() => loadTarget(manifest, swapped)).toThrow(/public/);
  });

  it('knows exactly the planned runs, in a form that the command can load', () => {
    // Node removes the types itself here, unlike Vitest, and refuses some TypeScript.
    const code = `
      const { PLANS } = await import('./tests/acceptance/load/plans.ts');
      await import('./tests/acceptance/load/scenario.ts');
      await import('./tests/acceptance/fixture.ts');
      console.log(Object.keys(PLANS).join());`;
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code],
      { cwd: rootDir, encoding: 'utf8', env: childEnv({}) }
    );
    expect(result.stdout.trim() || result.stderr).toBe(LOAD_PLANS.join());
  });
});

describe('commands as run from package.json', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const run = (file: string, args: string[] = []) => {
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', `scripts/${file}`, ...args],
      { cwd: rootDir, encoding: 'utf8', env: childEnv({}) }
    );
    return { code: result.status, output: result.stdout + result.stderr };
  };

  it('names staging explicitly in every staging command', () => {
    const names = Object.keys(scripts).filter((name) => name.startsWith('staging:'));
    expect(names.sort()).toEqual(
      Object.keys(commands)
        .map((name) => `staging:${name}`)
        .sort()
    );
    for (const name of names) expect(scripts[name]).toMatch(/ --target=staging$/);
  });

  it.each([
    ['deploy.ts', []],
    ['deploy-web.ts', []],
    ['migrate.ts', []],
    ['verify-staging.ts', []],
    ['staging.ts', ['worker:deploy']],
    ['staging.ts', []],
  ])('%s %j stops without a target', (file, args) => {
    expect(run(file, args).code).toBe(EXIT.missing);
  });

  it.each([
    ['deploy.ts', ['--target=production']],
    ['deploy.ts', ['--target=staging']],
    ['deploy-web.ts', ['--target=production']],
    ['migrate.ts', ['--target=production']],
    ['migrate.ts', ['--target=staging']],
    ['staging.ts', ['worker:deploy', '--target=production']],
    ['staging.ts', ['db:migrate', '--target=development']],
    ['staging.ts', ['worker:deploy', '--target=staging', '--force']],
    ['staging.ts', ['load', '--target=staging']],
    ['staging.ts', ['load', '--target=staging', '--plan=100']],
    ['staging.ts', ['load', '--target=production', '--plan=probe']],
  ])('%s %j is refused', (file, args) => {
    const { code, output } = run(file, args);
    expect(code).toBe(EXIT.mismatch);
    expect(output).toContain('Stopped:');
    expect(output).not.toMatch(/\bat .*:\d+:\d+/);
  });
});
