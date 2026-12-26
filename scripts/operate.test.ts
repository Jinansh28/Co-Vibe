import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAccount, passwordLink } from './operate/accounts.ts';
import { describeDocument } from './operate/backupDocuments.ts';
import {
  decryptBackup,
  encryptBackup,
  listBackups,
  removeOldBackups,
  writeBackup,
  type Backup,
} from './operate/backupFile.ts';
import { readCloudflare, readHealth, reportUsage } from './operate/usage.ts';
import { loadManifest, loadProductionManifest } from './lib/manifest.ts';
import { operate, restoreTarget, signIn, writableProjects } from './operate.ts';

const PASSPHRASE = 'made-up passphrase for a test';
const backup = (day: number, unread: string[] = []): Backup => ({
  createdAt: `2026-01-${String(day).padStart(2, '0')}T10:20:30.123Z`,
  environment: 'staging',
  project: 'abcdefghijklmnopqrst',
  commit: 'c1',
  database: {
    migrations: ['001.sql'],
    tables: { 'public.users': { rows: 1, json: '[{"note":"private text"}]', fingerprint: 'f' } },
    accounts: {},
  },
  documents: {},
  unread,
});

describe('backup file', () => {
  let dirs: string[];
  beforeEach(() => {
    dirs = [1, 2].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-backup-')));
  });
  afterEach(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

  it('opens only with the passphrase, and only unchanged', () => {
    const file = encryptBackup(backup(1), PASSPHRASE);
    expect(decryptBackup(file, PASSPHRASE)).toEqual(backup(1));
    expect(file.includes('private text')).toBe(false);
    expect(() => decryptBackup(file, PASSPHRASE + '.')).toThrow('passphrase is wrong');
    for (const at of [20, file.length - 1]) {
      const changed = Buffer.from(file);
      changed[at] ^= 1;
      expect(() => decryptBackup(changed, PASSPHRASE)).toThrow('damaged');
    }
    expect(() => encryptBackup(backup(1), 'short')).toThrow('16 characters');
  });

  it('keeps the newest backups and deletes nothing else', () => {
    const others = [
      'covibe-production-20260101T102030Z.backup',
      'covibe-staging-20260101T102030Z.backup.txt',
      'holiday.jpg',
    ];
    for (const name of others) fs.writeFileSync(path.join(dirs[0], name), 'x');
    for (const day of [1, 2])
      fs.writeFileSync(path.join(dirs[0], `covibe-staging-2026010${day}T102030Z.backup`), 'x');
    writeBackup(dirs, backup(3), PASSPHRASE);
    writeBackup(dirs, backup(4, ['w1']), PASSPHRASE);
    expect(removeOldBackups(dirs[0], 'staging', 2)).toEqual([
      'covibe-staging-20260101T102030Z.backup',
    ]);
    // An incomplete backup stays, and never counts as a good one.
    expect(fs.readdirSync(dirs[0]).sort()).toEqual(
      [
        ...others,
        'covibe-staging-20260102T102030Z.backup',
        'covibe-staging-20260103T102030Z.backup',
        'covibe-staging-20260104T102030Z.incomplete-backup',
      ].sort()
    );
    expect(listBackups(dirs[1], 'staging')).toHaveLength(1);
  });

  it('writes nothing if one folder is absent, for example a cloud drive', () => {
    expect(() => writeBackup([dirs[0], path.join(dirs[1], 'no')], backup(1), PASSPHRASE)).toThrow(
      'does not exist'
    );
    expect(fs.readdirSync(dirs[0])).toEqual([]);
  });

  it('refuses a damaged document', () => {
    expect(() => describeDocument(new Uint8Array([1, 2, 3]))).toThrow();
  });
});

describe('accounts', () => {
  const answers = (...list: Array<[number, unknown]>) => {
    const calls: Array<{ url: string; body: any }> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      const [status, body] = list[calls.length - 1];
      return Response.json(body, { status });
    }) as unknown as typeof fetch;
    const project = {
      supabase: 'https://db.test',
      secretKey: 'k',
      site: 'https://site.test',
      fetch: fetchFn,
    };
    return { calls, project };
  };
  const link = (page: string) =>
    `https://db.test/auth/v1/verify?token=t&type=recovery&redirect_to=${encodeURIComponent(page)}`;

  it('creates a confirmed account with a password that is never shown', async () => {
    const { calls, project } = answers([200, {}], [200, {}]);
    await createAccount(project, ' One@Example.invalid ');
    await createAccount(project, 'two@example.invalid');
    expect(calls[0].body).toMatchObject({ email: 'one@example.invalid', email_confirm: true });
    expect(calls[0].body.password.length).toBeGreaterThan(40);
    expect(calls[0].body.password).not.toBe(calls[1].body.password);
  });

  it('does not touch an account that exists', async () => {
    const { project } = answers([422, { error_code: 'email_exists' }]);
    await expect(createAccount(project, 'one@example.invalid')).rejects.toThrow('account:link');
  });

  it('returns a link only for the page of this site', async () => {
    const good = link('https://site.test/reset-password');
    const { calls, project } = answers(
      [200, { action_link: good }],
      [200, { action_link: link('https://other.test') }],
      [404, {}]
    );
    expect(await passwordLink(project, 'one@example.invalid')).toBe(good);
    expect(calls[0].body.type).toBe('recovery');
    await expect(passwordLink(project, 'one@example.invalid')).rejects.toThrow('does not allow');
    await expect(passwordLink(project, 'one@example.invalid')).rejects.toThrow('No account');
  });
});

describe('usage', () => {
  it('warns near a limit, and never shows an unknown value as fine', () => {
    const item = (name: string, used?: number) => ({ name, used, limit: 100, unit: '' });
    const { lines, problems } = reportUsage([item('low', 69), item('high', 70), item('none')]);
    expect(lines.map((line) => line.slice(0, 2))).toEqual(['ok', '!!', '??']);
    expect(problems).toHaveLength(2);
  });

  it('adds up the rows of Cloudflare, and keeps other values if one field is refused', async () => {
    const queries: string[] = [];
    const fetchFn = (async (_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body));
      queries.push(query);
      if (query.includes('duration')) return Response.json({ data: null, errors: [{}] });
      const [, kind, field] = query.match(/\{ (sum|max) \{ (\w+) \}/);
      const rows = [{ [kind]: { [field]: 2 } }, { [kind]: { [field]: 3 } }];
      return Response.json({ data: { viewer: { accounts: [{ rows }] } }, errors: null });
    }) as unknown as typeof fetch;
    const readings = await readCloudflare('a', 't', new Date('2026-01-02T03:00:00Z'), fetchFn);
    expect(readings.map(({ used }) => used)).toEqual([5, 5, undefined, 5, 5, 3]);
    expect(queries.every((query) => query.includes('2026-01-02'))).toBe(true);
    expect(queries.some((query) => query.includes('mutation'))).toBe(false);
  });

  it('counts a missing answer as a problem', async () => {
    const failing = (async () => Promise.reject(new Error('offline'))) as unknown as typeof fetch;
    expect((await readCloudflare('a', 't', new Date(), failing)).every((r) => !('used' in r))).toBe(
      true
    );
    expect(await readHealth('https://api.test', failing)).toBe('no answer');
  });
});

it('signs the backup account in with the server key only in production', async () => {
  const request = vi.spyOn(globalThis, 'fetch');
  request.mockImplementation(async () =>
    Response.json({ access_token: 'token', user: { id: 'backup-user' } })
  );
  const secret = 'sb_secret_fixture_0123456789';
  const env = {
    ...Object.fromEntries(
      ['STAGING', 'PRODUCTION'].flatMap((name) => [
        [`${name}_BACKUP_EMAIL`, 'backup@example.invalid'],
        [`${name}_BACKUP_PASSWORD`, 'made-up'],
        [`${name}_SUPABASE_PUBLISHABLE_KEY`, 'sb_publishable_fixture_0123456789'],
      ])
    ),
    PRODUCTION_SUPABASE_SECRET_KEY: secret,
  };
  try {
    await signIn(loadManifest(), env);
    await signIn(loadProductionManifest(), env);
    const keys = request.mock.calls.map(([, init]) => (init!.headers as any).apikey);
    expect(keys).toEqual(['sb_publishable_fixture_0123456789', secret]);
    await expect(
      signIn(loadProductionManifest(), { ...env, PRODUCTION_SUPABASE_SECRET_KEY: undefined })
    ).rejects.toThrow('PRODUCTION_SUPABASE_SECRET_KEY');
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    request.mockRestore();
  }
});

it('finds projects where the backup account may write', () => {
  const table = (rows: object[]) => ({
    rows: rows.length,
    json: JSON.stringify(rows),
    fingerprint: '',
  });
  const database = {
    ...backup(1).database,
    tables: {
      'public.users': table([
        { id: 'u1', auth_user_id: 'a1' },
        { id: 'u2', auth_user_id: 'a2' },
      ]),
      'public.project_members': table([
        { project_id: 'p1', user_id: 'u1', role: 'viewer' },
        { project_id: 'p2', user_id: 'u1', role: 'editor' },
        { project_id: 'p3', user_id: 'u2', role: 'owner' },
      ]),
    },
  };
  expect(writableProjects(database, 'a1')).toEqual(['p2']);
});

it('development can only be saved, and never under the name of staging', async () => {
  for (const command of ['restore:database', 'restore:documents', 'account:create', 'usage'])
    await expect(operate([command, '--target=development'], {})).rejects.toThrow('not support');
  const save = (ref: string, env = {}) =>
    operate(['backup', '--target=development', `--project-ref=${ref}`], env);
  await expect(save('')).rejects.toThrow('project-ref');
  await expect(save('nygyfveaqipwnwsnsxsa')).rejects.toThrow('staging project');
  const { projectRef } = loadProductionManifest().supabase;
  await expect(save(projectRef)).rejects.toThrow('production project');
  const other = 'postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres';
  await expect(save('zyxwvutsrqponmlkjihg', { DEVELOPMENT_DATABASE_URL: other })).rejects.toThrow(
    'does not belong'
  );
});

it.each(['backup', 'restore:database', 'account:create', 'usage'])(
  '%s has no default target, and never uses settings of staging for production',
  async (command) => {
    await expect(operate([command], {})).rejects.toThrow('Choose the environment');
    const env = {
      STAGING_BACKUP_FOLDERS: 'a;b',
      STAGING_BACKUP_PASSPHRASE: 'x'.repeat(20),
      STAGING_SUPABASE_SECRET_KEY: 'sb_secret_fixture_0123456789',
      CLOUDFLARE_ANALYTICS_TOKEN: undefined,
    };
    const args = [command, '--target=production', '--file=package.json'];
    await expect(operate(args, env)).rejects.toThrow(/^Missing (PRODUCTION_|CLOUDFLARE_)/);
  }
);

it('never restores data of one environment into another', () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const from = (environment: string) =>
    ({ environment, project: 'p', createdAt: 'now', commit: 'c' }) as Backup;
  const production = loadProductionManifest();
  expect(() => restoreTarget(production, from('staging'))).toThrow('not from production');
  expect(() => restoreTarget(loadManifest(), from('production'))).toThrow('not from staging');
  expect(() => restoreTarget(production, from('production'))).not.toThrow();
});
