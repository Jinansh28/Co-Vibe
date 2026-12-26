import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { childEnv, EXIT, GuardError, redact, rootDir, settingName } from './lib/guard';
import {
  confirmChange,
  loadManifest,
  loadProductionManifest,
  manifestChecksum,
  parseManifest,
  PRODUCTION_MANIFEST_PATH,
} from './lib/manifest';
import { resolveHostedDatabase } from './staging/database';
import { releaseCommands } from './staging/release';
import { checkWorkerHealth } from './staging/tests';
import { checkBuildRecord, distDir, scanBuild, webSettings } from './staging/web';
import { checkWranglerConfig, readWranglerConfig, workerConfig } from './staging/wrangler';

const production = loadProductionManifest();
const staging = loadManifest();
const read = (file: string) => fs.readFileSync(path.join(rootDir, file), 'utf8');
const copy = () => JSON.parse(fs.readFileSync(PRODUCTION_MANIFEST_PATH, 'utf8'));

async function exitCode(run: () => unknown): Promise<number | undefined> {
  try {
    await run();
  } catch (err) {
    if (err instanceof GuardError) return err.exitCode;
    throw err;
  }
  return undefined;
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-production-test-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('production manifest', () => {
  it('shares only the account, the region and its pooler with staging', () => {
    const values = (manifest: object) =>
      [manifest].flatMap(function flat(value: unknown): unknown[] {
        return value && typeof value === 'object' ? Object.values(value).flatMap(flat) : [value];
      });
    const other = new Set(values(staging));
    expect(new Set(values(production).filter((value) => other.has(value)))).toEqual(
      new Set([
        1,
        staging.supabase.region,
        staging.supabase.poolerHost,
        staging.cloudflare.accountId,
        staging.cloudflare.pagesBranch,
        'WORKSPACE_ROOM',
        'WorkspaceRoom',
        'sqlite',
      ])
    );
  });

  it.each([
    ['environment', (m: any) => (m.environment = 'staging')],
    ['project and URL', (m: any) => (m.supabase.projectRef = staging.supabase.projectRef)],
    ['region', (m: any) => (m.supabase.region = 'eu-west-1')],
    ['Worker name', (m: any) => (m.cloudflare.workerName = 'co-vibe-api')],
    ['Worker address', (m: any) => (m.cloudflare.workerUrl = staging.cloudflare.workerUrl)],
    ['site', (m: any) => (m.web = structuredClone(staging.web))],
    ['Pages project', (m: any) => (m.cloudflare.pagesProject = 'other')],
    ['storage type', (m: any) => (m.cloudflare.durableObjects[0].storage = 'kv')],
    ['migration tag', (m: any) => (m.cloudflare.migrationTags = ['staging-v1'])],
    ['runtime port of staging', (m: any) => (m.runtime.endpoint = staging.runtime.endpoint)],
    ['approval that is only text', (m: any) => (m.changesApproved = 'true')],
    ['key for test accounts', (m: any) => (m.testIdentities = staging.testIdentities)],
  ])('refuses a wrong %s', async (_name, change) => {
    const input = copy();
    change(input);
    expect(await exitCode(() => parseManifest(input, 'production'))).toBe(EXIT.mismatch);
  });

  it('needs an explicit decision about changes', async () => {
    const input = copy();
    delete input.changesApproved;
    expect(await exitCode(() => parseManifest(input, 'production'))).toBe(EXIT.missing);
  });

  it('contains no secret, and neither does the Worker file', () => {
    for (const file of ['config/production.manifest.json', 'apps/api/wrangler.production.toml'])
      expect(redact(read(file))).toBe(read(file));
  });
});

describe('lock of production', () => {
  const name = production.cloudflare.workerName;
  const approve = (manifest: any, answer: string) =>
    exitCode(() =>
      confirmChange(manifest, name, { env: {}, isTTY: true, ask: async () => answer })
    );

  it('refuses a change before it asks, even with the right name or in a workflow', async () => {
    const locked = { ...production, changesApproved: false };
    const ask = vi.fn(async () => name);
    await expect(confirmChange(locked, name, { env: {}, isTTY: true, ask })).rejects.toThrow(
      'locked'
    );
    expect(ask).not.toHaveBeenCalled();
    const workflow = { env: { GITHUB_ACTIONS: 'true', CONFIRM: name } };
    await expect(confirmChange(locked, name, workflow)).rejects.toThrow('locked');
  });

  it('still needs the typed name after the approval', async () => {
    const open = { ...production, changesApproved: true };
    expect(await approve(open, 'yes')).toBe(EXIT.unconfirmed);
    expect(await approve(open, name)).toBeUndefined();
  });

  it('guards every place that changes a remote system', () => {
    const calls = { 'staging/release.ts': 2, 'staging/database.ts': 1, 'operate.ts': 3 };
    for (const [file, count] of Object.entries(calls)) {
      const source = read(`scripts/${file}`);
      expect(source.match(/await confirmChange\(\s*manifest,/g), file).toHaveLength(count);
      expect(source, file).not.toContain('confirmTarget');
    }
  });
});

describe('production Worker configuration', () => {
  it('matches its manifest only', async () => {
    const config = await readWranglerConfig(workerConfig(production));
    expect(() => checkWranglerConfig(config, production)).not.toThrow();
    expect(() => checkWranglerConfig(config, staging)).toThrow(/name does not match/);
    const other = await readWranglerConfig(workerConfig(staging));
    expect(() => checkWranglerConfig(other, production)).toThrow(/name does not match/);
  });

  it('cannot be overwritten by a deployment of the local file', async () => {
    const local = await readWranglerConfig(path.join(rootDir, 'apps/api/wrangler.toml'));
    expect(local.name).not.toBe(production.cloudflare.workerName);
    expect(() => checkWranglerConfig(local, production)).toThrow(/name does not match/);
  });

  it('refuses a Worker that reports staging', async () => {
    const answer = (environment: string) =>
      vi.fn(async () => Response.json({ environment, status: 'ok', commit: 'c1' })) as any;
    const code = (environment: string) =>
      exitCode(() => checkWorkerHealth(production, 'c1', answer(environment)));
    expect(await code('production')).toBeUndefined();
    expect(await code('staging')).toBe(EXIT.mismatch);
  });
});

describe('production site and database', () => {
  it('reads no setting of staging', async () => {
    const key = 'sb_publishable_fixture_0123456789';
    const url = `postgresql://postgres:x@db.${production.supabase.projectRef}.supabase.co:5432/postgres`;
    const env = { STAGING_SUPABASE_PUBLISHABLE_KEY: key, STAGING_DATABASE_URL: url };
    expect(await exitCode(() => webSettings(production, env))).toBe(EXIT.missing);
    expect(await exitCode(() => resolveHostedDatabase(production, env))).toBe(EXIT.missing);
    expect(
      webSettings(production, {
        PRODUCTION_SUPABASE_PUBLISHABLE_KEY: key,
        PRODUCTION_TURNSTILE_SITE_KEY: '0x4AAAAAAAfixture0123',
      })
    ).toMatchObject({
      VITE_SUPABASE_URL: production.supabase.url,
      VITE_TURNSTILE_SITE_KEY: '0x4AAAAAAAfixture0123',
    });
    expect(
      await exitCode(() => resolveHostedDatabase(production, { PRODUCTION_DATABASE_URL: url }))
    ).toBeUndefined();
    const other = url.replace(production.supabase.projectRef, staging.supabase.projectRef);
    expect(
      await exitCode(() => resolveHostedDatabase(production, { PRODUCTION_DATABASE_URL: other }))
    ).toBe(EXIT.mismatch);
  });

  it('builds no site without a real bot check', async () => {
    const build = (site?: string) =>
      exitCode(() =>
        webSettings(production, {
          PRODUCTION_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_fixture_0123456789',
          PRODUCTION_TURNSTILE_SITE_KEY: site,
        })
      );
    expect(await build()).toBe(EXIT.missing);
    // The test key of Cloudflare lets everybody pass.
    expect(await build('1x00000000000000000000AA')).toBe(EXIT.mismatch);
  });

  it('refuses a build of staging, or one that names it', async () => {
    const good = [
      production.supabase.url,
      production.cloudflare.workerUrl,
      production.runtime.endpoint,
    ].join(' ');
    const scan = (text: string) => {
      fs.writeFileSync(path.join(dir, 'app.js'), text);
      return exitCode(() => scanBuild(dir, production));
    };
    expect(await scan(good)).toBeUndefined();
    expect(await scan(`${good} ${staging.cloudflare.workerUrl}`)).toBe(EXIT.mismatch);
    expect(await scan(`${good} ${staging.web.origin}`)).toBe(EXIT.mismatch);
    expect(await scan(`${good} ${staging.supabase.url}`)).toBe(EXIT.mismatch);
    const record = { environment: 'staging' as const, commit: 'c1', files: 'f' };
    expect(
      await exitCode(() =>
        checkBuildRecord({ ...record, manifest: manifestChecksum(production) }, production, 'c1')
      )
    ).toBe(EXIT.mismatch);
    expect(distDir(production)).not.toBe(distDir(staging));
  });

  it('keeps the finished site out of Git', () => {
    expect(read('.gitignore').split(/\r?\n/)).toContain(path.basename(distDir(production)));
  });
});

describe('production commands as run from package.json', () => {
  const { scripts } = JSON.parse(read('package.json'));
  const run = (file: string, args: string[]) => {
    const result = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', `scripts/${file}`, ...args],
      { cwd: rootDir, encoding: 'utf8', env: childEnv({}) }
    );
    return { code: result.status, output: result.stdout + result.stderr };
  };

  it('names production explicitly, and has no command for tests, load or cleanup', () => {
    const names = Object.keys(scripts).filter((name) => name.startsWith('production:'));
    expect(names.sort()).toEqual(
      Object.keys(releaseCommands)
        .map((name) => `production:${name}`)
        .sort()
    );
    expect(names.join()).not.toMatch(/test|load|clean/);
    for (const name of names) expect(scripts[name]).toMatch(/ --target=production$/);
  });

  it.each([
    [['worker:deploy'], EXIT.missing],
    [['test', '--target=production'], EXIT.missing],
    [['worker:deploy', '--target=staging'], EXIT.mismatch],
    [['worker:deploy', '--target=production', '--force'], EXIT.mismatch],
  ])('%j is refused', (args, code) => {
    const result = run('production.ts', args);
    expect(result.code).toBe(code);
    expect(result.output).toContain('Stopped:');
  });

  it('uses the names of its own environment', () => {
    expect(settingName('production', 'DATABASE_URL')).toBe('PRODUCTION_DATABASE_URL');
  });
});
