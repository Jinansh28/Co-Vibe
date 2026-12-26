import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import {
  currentCommit,
  GuardError,
  isEntrypoint,
  mismatch,
  missing,
  option,
  requireVar,
  runCommand,
  selectEnvironment,
  settingName,
  showTarget,
  type Environment,
} from './lib/guard.ts';
import {
  confirmChange,
  loadManifest,
  loadProductionManifest,
  type Manifest,
} from './lib/manifest.ts';
import { withThrowawayServer } from './lib/throwawayDatabase.ts';
import { isSupabaseProject, parseDatabaseUrl, type DatabaseTarget } from './migrate.ts';
import { createAccount, passwordLink, type AuthProject } from './operate/accounts.ts';
import {
  readDatabase,
  restoreDatabase,
  restoreForCheck,
  type Database,
} from './operate/backupDatabase.ts';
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
import { resolveHostedDatabase } from './staging/database.ts';
import { requireSecretKey } from './staging/testResources.ts';
import { checkPublishableKey } from './staging/web.ts';

type Vars = Record<string, string | undefined>;

/** The two or more folders of the backups, separated by `;`. One of them should be elsewhere. */
function backupFolders(env: Vars, environment: Environment): string[] {
  const name = settingName(environment, 'BACKUP_FOLDERS');
  const dirs = requireVar(env, name).split(';').filter(Boolean);
  if (new Set(dirs).size < 2) throw missing(`${name} needs two folders`);
  return dirs;
}

async function withDatabase<T>(
  manifest: Manifest,
  env: Vars,
  work: (db: Database) => Promise<T>
): Promise<T> {
  return connected(resolveHostedDatabase(manifest, env), env, manifest.environment, work);
}

/** The certificate is always checked. */
async function connected<T>(
  target: DatabaseTarget,
  env: Vars,
  environment: Environment,
  work: (db: Database) => Promise<T>
): Promise<T> {
  const caSetting = settingName(environment, 'DATABASE_CA_FILE');
  const caFile = requireVar(env, caSetting);
  if (!fs.existsSync(caFile)) throw missing(`${caSetting} does not exist`);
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
export async function signIn(
  manifest: Manifest,
  env: Vars
): Promise<RoomAccess & { user: string }> {
  const setting = (name: string) => settingName(manifest.environment, name);
  const keyName = setting('SUPABASE_PUBLISHABLE_KEY');
  // Only the secret key lets a program pass the bot check of production. The password still counts.
  const apikey =
    manifest.environment === 'production'
      ? requireSecretKey(env, setting('SUPABASE_SECRET_KEY'))
      : checkPublishableKey(requireVar(env, keyName), keyName);
  const response = await fetch(`${manifest.supabase.url}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: {
      apikey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: requireVar(env, setting('BACKUP_EMAIL')),
      password: requireVar(env, setting('BACKUP_PASSWORD')),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const { access_token: token, user } = (await response.json().catch(() => ({}))) as any;
  if (!response.ok || !token || !user?.id)
    throw new GuardError(
      'failed',
      `The backup account could not sign in (HTTP ${response.status})`
    );
  return { api: manifest.cloudflare.workerUrl, token, user: user.id };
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

/** Projects where the backup account could do more than read. */
export function writableProjects(database: Backup['database'], account: string): string[] {
  const table = (name: string): any[] => JSON.parse(database.tables[name].json);
  const person = table('public.users').find((row) => row.auth_user_id === account);
  return table('public.project_members')
    .filter((row) => row.user_id === person?.id && row.role !== 'viewer')
    .map((row) => row.project_id);
}

/**
 * Development has no hosted rooms, so its backup is the database only. Its reference is not in
 * this public repository and must be typed.
 */
async function backUpDevelopment(args: string[], env: Vars): Promise<void> {
  const ref = option(args, 'project-ref');
  if (!ref || !/^[a-z]{20}$/.test(ref)) throw missing('Add --project-ref=<development project>');
  if (ref === loadManifest().supabase.projectRef) throw mismatch('This is the staging project');
  if (ref === loadProductionManifest().supabase.projectRef)
    throw mismatch('This is the production project');
  const target = parseDatabaseUrl(requireVar(env, 'DEVELOPMENT_DATABASE_URL'));
  if (!isSupabaseProject(target, ref, /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/))
    throw mismatch('DEVELOPMENT_DATABASE_URL does not belong to the project in --project-ref');
  const dirs = backupFolders(env, 'development');
  const backup: Backup = {
    createdAt: new Date().toISOString(),
    environment: 'development',
    project: ref,
    commit: currentCommit(),
    database: await connected(target, env, 'development', readDatabase),
    documents: {},
    unread: [],
  };
  const name = writeBackup(dirs, backup, requireVar(env, 'DEVELOPMENT_BACKUP_PASSPHRASE'));
  console.log(`${name}: the database only, ${dirs.length} copies. Now run backup:verify`);
}

async function backUp(manifest: Manifest, env: Vars): Promise<void> {
  const dirs = backupFolders(env, manifest.environment);
  const passphrase = requireVar(env, settingName(manifest.environment, 'BACKUP_PASSPHRASE'));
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
  const writable = writableProjects(database, access.user);
  if (writable.length)
    throw new GuardError(
      'failed',
      `The backup is complete, but the backup account may write. Set it to Viewer in these ` +
        `projects: ${writable.join(', ')}`
    );
}

function openBackup(args: string[], env: Vars, environment: Environment): Backup {
  const file = option(args, 'file');
  if (!file) throw missing('Choose the backup with --file=<path>');
  const passphrase = requireVar(env, settingName(environment, 'BACKUP_PASSPHRASE'));
  return decryptBackup(fs.readFileSync(file), passphrase);
}

/** Restores into a database on this computer, which is removed afterwards. */
export async function verifyBackup(backup: Backup): Promise<void> {
  const rows = await withThrowawayServer(async ({ create }) => {
    const db = await create('restored', 'supabase');
    return restoreForCheck(db, backup.database);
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

/** Data of one environment never goes into another. */
export function restoreTarget(manifest: Manifest, backup: Backup): void {
  if (backup.environment !== manifest.environment)
    throw mismatch(`This backup is from ${backup.environment}, not from ${manifest.environment}`);
  showTarget('Restore', {
    into: `${manifest.environment}, ${manifest.supabase.projectRef}`,
    from: `${backup.environment}, ${backup.project}`,
    created: backup.createdAt,
    commit: backup.commit,
  });
}

async function restoreRooms(manifest: Manifest, backup: Backup, env: Vars): Promise<void> {
  restoreTarget(manifest, backup);
  await confirmChange(manifest, manifest.cloudflare.workerName, { env });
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

async function showUsage(manifest: Manifest, env: Vars): Promise<void> {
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
  for (const dir of backupFolders(env, manifest.environment)) {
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

const authProject = (manifest: Manifest, env: Vars): AuthProject => ({
  supabase: manifest.supabase.url,
  secretKey: requireSecretKey(env, settingName(manifest.environment, 'SUPABASE_SECRET_KEY')),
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

async function account(manifest: Manifest, env: Vars, create: boolean): Promise<void> {
  const project = authProject(manifest, env);
  showTarget(create ? 'New account' : 'New password link', {
    environment: manifest.environment,
    project: manifest.supabase.projectRef,
    site: project.site,
  });
  const email = await askEmail();
  await confirmChange(manifest, manifest.supabase.projectRef, { env });
  if (create) await createAccount(project, email);
  console.log(
    'Send this link only to its person. It works once, and opens the page for a new password.\n' +
      'If it was opened before, or is too old, make another one with account:link.\n'
  );
  console.log(await passwordLink(project, email));
}

export async function operate(args: string[], env: Vars = process.env): Promise<void> {
  const [command] = args;
  const readOnly = command === 'backup' || command === 'backup:verify';
  const environment = selectEnvironment(
    args,
    readOnly ? ['staging', 'production', 'development'] : ['staging', 'production']
  );
  if (environment === 'development')
    return command === 'backup'
      ? backUpDevelopment(args, env)
      : verifyBackup(openBackup(args, env, environment));
  const manifest = environment === 'production' ? loadProductionManifest() : loadManifest();
  switch (command) {
    case 'backup':
      return backUp(manifest, env);
    case 'backup:verify':
      return verifyBackup(openBackup(args, env, environment));
    case 'restore:database': {
      const backup = openBackup(args, env, environment);
      restoreTarget(manifest, backup);
      await confirmChange(manifest, manifest.supabase.projectRef, { env });
      const rows = await withDatabase(manifest, env, (db) => restoreDatabase(db, backup.database));
      return console.log(`Restored ${rows} rows`);
    }
    case 'restore:documents':
      return restoreRooms(manifest, openBackup(args, env, environment), env);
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
