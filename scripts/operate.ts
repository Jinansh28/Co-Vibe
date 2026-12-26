import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import {
  confirmTarget,
  currentCommit,
  GuardError,
  isEntrypoint,
  mismatch,
  missing,
  option,
  requireVar,
  runCommand,
  selectEnvironment,
  showTarget,
} from './lib/guard.ts';
import { loadManifest, type StagingManifest } from './lib/manifest.ts';
import { withThrowawayServer } from './lib/throwawayDatabase.ts';
import { migrationsDir, runMigrations } from './migrate.ts';
import { createAccount, passwordLink, type AuthProject } from './operate/accounts.ts';
import { readDatabase, restoreDatabase, type Database } from './operate/backupDatabase.ts';
import {
  describeDocument,
  readDocument,
  restoreDocument,
  type RoomAccess,
} from './operate/backupDocuments.ts';
import {
  decryptBackup,
  listBackups,
  removeOldBackups,
  writeBackup,
  type Backup,
} from './operate/backupFile.ts';
import { readCloudflare, readHealth, readSupabase, reportUsage } from './operate/usage.ts';
import { resolveStagingDatabase } from './staging/database.ts';
import { requireSecretKey } from './staging/testResources.ts';
import { checkPublishableKey } from './staging/web.ts';

type Vars = Record<string, string | undefined>;

/** The two or more folders of the backups, separated by `;`. One of them should be elsewhere. */
function backupFolders(env: Vars): string[] {
  const dirs = requireVar(env, 'STAGING_BACKUP_FOLDERS').split(';').filter(Boolean);
  if (new Set(dirs).size < 2) throw missing('STAGING_BACKUP_FOLDERS needs two folders');
  return dirs;
}

async function withDatabase<T>(
  manifest: StagingManifest,
  env: Vars,
  work: (db: Database) => Promise<T>
): Promise<T> {
  const target = resolveStagingDatabase(manifest, env);
  const caFile = requireVar(env, 'STAGING_DATABASE_CA_FILE');
  if (!fs.existsSync(caFile)) throw missing('STAGING_DATABASE_CA_FILE does not exist');
  const { Client } = (await import('pg')).default;
  const client = new Client({
    ...target,
    ssl: { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true },
    connectionTimeoutMillis: 15_000,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Signs in like a person on the site, so the rooms apply the roles of this account. */
async function signIn(manifest: StagingManifest, env: Vars): Promise<RoomAccess> {
  const response = await fetch(`${manifest.supabase.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey: checkPublishableKey(requireVar(env, 'STAGING_SUPABASE_PUBLISHABLE_KEY')),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: requireVar(env, 'STAGING_BACKUP_EMAIL'),
      password: requireVar(env, 'STAGING_BACKUP_PASSWORD'),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const { access_token: token } = (await response.json().catch(() => ({}))) as any;
  if (!response.ok || !token)
    throw new GuardError(
      'failed',
      `The backup account could not sign in (HTTP ${response.status})`
    );
  return { api: manifest.cloudflare.workerUrl, token };
}

/** Asks one room after the other. A failure is reported at the end and hides no other room. */
export async function collectDocuments(access: RoomAccess, workspaces: string[]) {
  const documents: Backup['documents'] = {};
  const unread: string[] = [];
  for (const id of workspaces) {
    try {
      const document = await readDocument(access, id);
      if (document) documents[id] = document;
    } catch {
      unread.push(id);
    }
  }
  return { documents, unread };
}

async function backUp(manifest: StagingManifest, env: Vars): Promise<void> {
  const dirs = backupFolders(env);
  const passphrase = requireVar(env, 'STAGING_BACKUP_PASSPHRASE');
  const access = await signIn(manifest, env);
  const createdAt = new Date().toISOString();
  const database = await withDatabase(manifest, env, readDatabase);
  const workspaces: Array<{ id: string }> = JSON.parse(database.tables['public.workspaces'].json);
  const rooms = await collectDocuments(
    access,
    workspaces.map(({ id }) => id)
  );
  const name = writeBackup(
    dirs,
    {
      createdAt,
      environment: manifest.environment,
      project: manifest.supabase.projectRef,
      commit: currentCommit(),
      database,
      ...rooms,
    },
    passphrase
  );
  const rows = Object.values(database.tables).reduce((sum, table) => sum + table.rows, 0);
  const saved = Object.keys(rooms.documents).length;
  console.log(`${name}: ${rows} rows, ${saved} documents, ${dirs.length} copies`);
  if (rooms.unread.length)
    throw new GuardError(
      'failed',
      `The backup is NOT complete. The backup account cannot read these workspaces, so it may ` +
        `not be a member of their projects: ${rooms.unread.join(', ')}. No old backup was deleted`
    );
  for (const dir of dirs) removeOldBackups(dir, manifest.environment);
}

function openBackup(args: string[], env: Vars): Backup {
  const file = option(args, 'file');
  if (!file) throw missing('Choose the backup with --file=<path>');
  return decryptBackup(fs.readFileSync(file), requireVar(env, 'STAGING_BACKUP_PASSPHRASE'));
}

/** Restores into a database on this computer, which is removed afterwards. */
export async function verifyBackup(backup: Backup): Promise<void> {
  const rows = await withThrowawayServer(async ({ create }) => {
    const db = await create('restored', 'supabase');
    await runMigrations(db, migrationsDir);
    return restoreDatabase(db, backup.database);
  });
  const documents = Object.values(backup.documents);
  for (const { state, fingerprint } of documents)
    if (describeDocument(Buffer.from(state, 'base64')).fingerprint !== fingerprint)
      throw mismatch('A saved document does not match its fingerprint');
  const age = Math.round((Date.now() - Date.parse(backup.createdAt)) / 3_600_000);
  console.log(
    `The backup is good: ${rows} rows and ${documents.length} documents, ${age} hours old`
  );
  if (backup.unread.length)
    throw new GuardError('failed', `It lacks the documents of ${backup.unread.length} workspaces`);
}

const restoreTarget = (manifest: StagingManifest, backup: Backup) =>
  showTarget('Restore', {
    into: `${manifest.environment}, ${manifest.supabase.projectRef}`,
    from: `${backup.environment}, ${backup.project}`,
    created: backup.createdAt,
    commit: backup.commit,
  });

async function restoreRooms(manifest: StagingManifest, backup: Backup, env: Vars): Promise<void> {
  restoreTarget(manifest, backup);
  await confirmTarget(manifest.cloudflare.workerName, { env });
  const access = await signIn(manifest, env);
  let failed = 0;
  for (const [id, document] of Object.entries(backup.documents)) {
    await restoreDocument(access, id, document).then(
      () => console.log(`ok  ${id}`),
      (err: Error) => {
        failed++;
        console.error(`!!  ${id}: ${err.message}`);
      }
    );
  }
  if (failed) throw new GuardError('failed', `${failed} documents were not restored`);
}

async function showUsage(manifest: StagingManifest, env: Vars): Promise<void> {
  const readings = [
    ...(await readCloudflare(
      manifest.cloudflare.accountId,
      requireVar(env, 'CLOUDFLARE_ANALYTICS_TOKEN')
    )),
    ...(await withDatabase(manifest, env, async (db) => {
      await db.query('SET default_transaction_read_only = on');
      return readSupabase(db);
    })),
  ];
  const { lines, problems } = reportUsage(readings);
  const health = await readHealth(manifest.cloudflare.workerUrl);
  lines.push(`${health === 'ok' ? 'ok' : '!!'}  Worker health: ${health}`);
  if (health !== 'ok') problems.push(`Worker health: ${health}`);
  for (const dir of backupFolders(env)) {
    const [newest] = fs.existsSync(dir) ? listBackups(dir, manifest.environment) : [];
    const stamp = newest?.match(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/);
    const [, y, mo, d, h, mi, s] = stamp ?? [];
    const hours = stamp
      ? (Date.now() - Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`)) / 3_600_000
      : Infinity;
    const text = stamp ? `${Math.round(hours)} hours old` : 'none';
    lines.push(`${hours < 48 ? 'ok' : '!!'}  Newest complete backup in ${dir}: ${text}`);
    if (hours >= 48) problems.push(`Newest complete backup in ${dir}: ${text}`);
  }
  console.log(lines.join('\n'));
  console.log('Only in the Supabase dashboard: egress, of 5 GB a month');
  if (problems.length)
    throw new GuardError('failed', `Needs attention:\n  ${problems.join('\n  ')}`);
}

const authProject = (manifest: StagingManifest, env: Vars): AuthProject => ({
  supabase: manifest.supabase.url,
  secretKey: requireSecretKey(env),
  site: manifest.web.origin,
});

/** An address on the command line would stay in the history of the shell. */
async function askEmail(): Promise<string> {
  if (!process.stdin.isTTY) throw missing('Run this command in a terminal');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await prompt.question('E-mail address of the person: ');
  } finally {
    prompt.close();
  }
}

async function account(manifest: StagingManifest, env: Vars, create: boolean): Promise<void> {
  const project = authProject(manifest, env);
  showTarget(create ? 'New account' : 'New password link', {
    environment: manifest.environment,
    project: manifest.supabase.projectRef,
    site: project.site,
  });
  const email = await askEmail();
  await confirmTarget(manifest.supabase.projectRef, { env });
  if (create) await createAccount(project, email);
  console.log(
    'Send this link only to its person. It works once, and opens the page for a new password.\n' +
      'If it was opened before, or is too old, make another one with account:link.\n'
  );
  console.log(await passwordLink(project, email));
}

export async function operate(args: string[], env: Vars = process.env): Promise<void> {
  const [command] = args;
  // Production is refused here until it has a reviewed manifest.
  selectEnvironment(args, ['staging']);
  const manifest = loadManifest();
  switch (command) {
    case 'backup':
      return backUp(manifest, env);
    case 'backup:verify':
      return verifyBackup(openBackup(args, env));
    case 'restore:database': {
      const backup = openBackup(args, env);
      restoreTarget(manifest, backup);
      await confirmTarget(manifest.supabase.projectRef, { env });
      const rows = await withDatabase(manifest, env, (db) => restoreDatabase(db, backup.database));
      return console.log(`Restored ${rows} rows`);
    }
    case 'restore:documents':
      return restoreRooms(manifest, openBackup(args, env), env);
    case 'account:create':
      return account(manifest, env, true);
    case 'account:link':
      return account(manifest, env, false);
    case 'usage':
      return showUsage(manifest, env);
    default:
      throw missing(
        'Choose a command: backup, backup:verify, restore:database, restore:documents, ' +
          'account:create, account:link, usage'
      );
  }
}

if (isEntrypoint(import.meta.url)) await runCommand(() => operate(process.argv.slice(2)));
