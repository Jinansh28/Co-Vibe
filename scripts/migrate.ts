import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import {
  confirmTarget,
  isEntrypoint,
  mismatch,
  missing,
  option,
  rootDir,
  runCommand,
  selectEnvironment,
  sha256,
  showTarget,
} from './lib/guard.ts';

export interface DatabaseExecutor {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export interface MigrationFile {
  name: string;
  sql: string;
}

export const migrationsDir = path.join(rootDir, 'infrastructure/db/migrations');

/** Any fixed number works. It stops two runs from migrating one database at the same time. */
const MIGRATION_LOCK = 7_015_001;

/**
 * The part of migration 001 that plain PostgreSQL needs. Supabase already provides auth.users and
 * refuses new tables in that schema, so the runner leaves these statements out when it exists.
 * Migration 001 itself is never edited, because databases have already recorded it.
 */
const AUTH_BOOTSTRAP = `CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT
);
`;

const unixLines = (text: string) => text.replaceAll('\r\n', '\n');

/** Ignores line endings, so Windows and Linux checkouts give the same checksum. */
export const migrationChecksum = (sql: string) => sha256(unixLines(sql));

function rowsOf<T>(result: unknown): T[] {
  return Array.isArray(result) ? result : ((result as { rows?: T[] } | null)?.rows ?? []);
}

/**
 * Ensures the `schema_migrations` table exists.
 */
export async function ensureMigrationTable(db: DatabaseExecutor): Promise<void> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  // Empty for migrations recorded before checksums existed.
  await db.query('ALTER TABLE public.schema_migrations ADD COLUMN IF NOT EXISTS checksum TEXT;');
}

/**
 * Gets a set of already applied migration file names.
 */
export async function getAppliedMigrations(db: DatabaseExecutor): Promise<Set<string>> {
  await ensureMigrationTable(db);
  const result = await db.query('SELECT name FROM public.schema_migrations ORDER BY id ASC;');
  return new Set(rowsOf<{ name: string }>(result).map((row) => row.name));
}

/**
 * Reads SQL migration files from the target migrations directory.
 */
export function loadMigrationFiles(dir: string): MigrationFile[] {
  if (!fs.existsSync(dir)) {
    throw new Error(`Migrations directory does not exist: ${dir}`);
  }

  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, sql: fs.readFileSync(path.join(dir, name), 'utf-8') }));
}

/** The SQL to run for one file. Only migration 001 differs, and only where auth.users exists. */
export function sqlForDatabase({ name, sql }: MigrationFile, managedAuth: boolean): string {
  if (!managedAuth || name !== '001_initial_schema.sql') return sql;
  const parts = unixLines(sql).split(AUTH_BOOTSTRAP);
  if (parts.length !== 2) {
    throw mismatch('Migration 001 does not contain the expected auth statements');
  }
  return parts.join('');
}

export interface MigrationPlan {
  applied: string[];
  pending: string[];
  managedAuth: boolean;
}

/** Read-only. Stops when the database and the files disagree about what was applied. */
export async function planMigrations(
  db: DatabaseExecutor,
  files: MigrationFile[]
): Promise<MigrationPlan> {
  const [state] = rowsOf<{ ledger: string | null; checksum: boolean; auth: string | null }>(
    await db.query(`
      SELECT to_regclass('public.schema_migrations')::text AS ledger,
             to_regclass('auth.users')::text AS auth,
             EXISTS (
               SELECT 1 FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'schema_migrations'
                 AND column_name = 'checksum'
             ) AS checksum;
    `)
  );
  const recorded = state?.ledger
    ? rowsOf<{ name: string; checksum: string | null }>(
        await db.query(
          `SELECT name, ${state.checksum ? 'checksum' : 'NULL AS checksum'} FROM public.schema_migrations ORDER BY id;`
        )
      )
    : [];
  const byName = new Map(files.map((file) => [file.name, file]));
  const unknown = recorded.filter((row) => !byName.has(row.name)).map((row) => row.name);
  if (unknown.length) {
    throw mismatch(
      `The database has migrations that are not in this commit: ${unknown.join(', ')}`
    );
  }
  const changed = recorded.filter(
    (row) => row.checksum && row.checksum !== migrationChecksum(byName.get(row.name)!.sql)
  );
  if (changed.length) {
    throw mismatch(
      `These files changed after they were applied: ${changed.map((row) => row.name).join(', ')}`
    );
  }
  const applied = recorded.map((row) => row.name);
  return {
    applied,
    pending: files.map((file) => file.name).filter((name) => !applied.includes(name)),
    managedAuth: Boolean(state?.auth),
  };
}

/**
 * Runs pending migrations. Each file and its record are one transaction, so a failure cannot leave
 * a change applied but unrecorded.
 */
export async function runMigrations(db: DatabaseExecutor, dir: string): Promise<MigrationResult> {
  const files = loadMigrationFiles(dir);
  await db.query('SELECT pg_advisory_lock($1);', [MIGRATION_LOCK]);
  try {
    const appliedSet = await getAppliedMigrations(db);
    const { managedAuth } = await planMigrations(db, files);
    const applied: string[] = [];
    const skipped: string[] = [];

    for (const file of files) {
      if (appliedSet.has(file.name)) {
        skipped.push(file.name);
        continue;
      }
      await db.query('BEGIN;');
      try {
        await db.query(sqlForDatabase(file, managedAuth));
        await db.query(
          'INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING;',
          [file.name, migrationChecksum(file.sql)]
        );
        await db.query('COMMIT;');
      } catch (err) {
        await db.query('ROLLBACK;');
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(`${file.name} failed and was rolled back: ${reason}`);
      }
      applied.push(file.name);
    }
    return { applied, skipped };
  } finally {
    await db.query('SELECT pg_advisory_unlock($1);', [MIGRATION_LOCK]);
  }
}

/** Tables named in the migrations, so a check cannot miss one that was added later. */
export function applicationTables(files: MigrationFile[]): string[] {
  const names = files.flatMap(({ sql }) =>
    [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (?:public\.)?(\w+)\s*\(/g)].map(
      (match) => match[1]
    )
  );
  return [...new Set(names)].sort();
}

/** Checks the finished schema. Works on plain PostgreSQL too, where Supabase roles are absent. */
export async function verifySchema(db: DatabaseExecutor, files: MigrationFile[]): Promise<void> {
  const tables = applicationTables(files);
  const rows = rowsOf<Record<string, any>>(
    await db.query(
      `SELECT t.name,
              c.oid IS NOT NULL AS present,
              COALESCE(c.relrowsecurity, false) AS rls,
              (SELECT bool_and(has_table_privilege(r.rolname, c.oid, p.name))
                 FROM pg_roles r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p(name)
                WHERE r.rolname = 'service_role') AS server,
              (SELECT bool_or(has_table_privilege(r.rolname, c.oid, p.name))
                 FROM pg_roles r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS p(name)
                WHERE r.rolname IN ('anon', 'authenticated')) AS public
         FROM unnest($1::text[]) AS t(name)
         LEFT JOIN pg_class c ON c.oid = to_regclass('public.' || t.name);`,
      [tables]
    )
  );
  const problems = rows.flatMap((row) => [
    ...(row.present ? [] : [`${row.name} is missing`]),
    ...(row.present && !row.rls ? [`${row.name} has no row-level security`] : []),
    ...(row.server === false ? [`the Worker cannot use ${row.name}`] : []),
    ...(row.public === true ? [`public keys can reach ${row.name}`] : []),
  ]);
  if (rows.length !== tables.length || problems.length) {
    throw new Error(`The migrated schema is not correct: ${problems.join('; ') || 'no result'}`);
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface DatabaseTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** Parses a connection string. Query settings are refused, because they can replace the host. */
export function parseDatabaseUrl(value: string): DatabaseTarget {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw mismatch('The database address is not a valid URL');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.search || url.hash) {
    throw mismatch('The database address must be a plain postgresql:// URL without extra settings');
  }
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
  };
}

/** True when the host and user both belong to this Supabase project. */
export function isSupabaseProject(target: DatabaseTarget, ref: string, pooler: RegExp): boolean {
  const direct = target.host === `db.${ref}.supabase.co` && target.user === 'postgres';
  const pooled = pooler.test(target.host) && target.user === `postgres.${ref}`;
  return target.port === 5432 && target.database === 'postgres' && (direct || pooled);
}

type Vars = Record<string, string | undefined>;

/** The target for `pnpm db:migrate`. Staging has its own command and is refused here. */
export function resolveMigrationTarget(args: string[], env: Vars, dotEnv: Vars) {
  const environment = selectEnvironment(args, ['local', 'development']);
  const value = env.DATABASE_URL || (environment === 'development' ? dotEnv.DATABASE_URL : '');
  if (!value) throw missing('Missing DATABASE_URL');
  const target = parseDatabaseUrl(value);
  if (environment === 'local') {
    if (!LOOPBACK.has(target.host)) {
      throw mismatch('--target=local accepts a database on this computer only');
    }
    return { environment, target, name: target.database };
  }
  const ref = option(args, 'project-ref');
  if (!ref) throw missing('Add --project-ref=<the development project reference>');
  if (!/^[a-z]{20}$/.test(ref)) throw mismatch('--project-ref is not a project reference');
  if (!isSupabaseProject(target, ref, /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/)) {
    throw mismatch('DATABASE_URL does not belong to the project in --project-ref');
  }
  return { environment, target, name: ref };
}

/** The staging project, so the development command can refuse it even if it is typed correctly. */
function stagingReference(): string | null {
  const file = path.join(rootDir, 'config/staging.manifest.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')).supabase?.projectRef ?? null;
}

async function main() {
  const envFile = path.join(rootDir, '.env');
  const dotEnv = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
  const { environment, target, name } = resolveMigrationTarget(
    process.argv.slice(2),
    process.env,
    dotEnv
  );
  if (name === stagingReference()) {
    throw mismatch('This is the staging project. Use pnpm staging:db:migrate');
  }

  const { Client } = (await import('pg')).default;
  const client = new Client({
    ...target,
    host: target.host.replace(/^\[|\]$/g, ''),
    ssl: environment === 'local' ? undefined : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15_000,
  });
  await client.connect();
  try {
    const db: DatabaseExecutor = { query: (sql, params) => client.query(sql, params) };
    const files = loadMigrationFiles(migrationsDir);
    const plan = await planMigrations(db, files);
    showTarget('Migration target', {
      environment,
      host: target.host,
      database: name,
      applied: String(plan.applied.length),
      pending: plan.pending.join(', ') || 'none',
    });
    if (!plan.pending.length) return;
    await confirmTarget(name);
    const result = await runMigrations(db, migrationsDir);
    await verifySchema(db, files);
    console.log(`Migrations complete. Applied: ${result.applied.join(', ')}`);
  } finally {
    await client.end();
  }
}

if (isEntrypoint(import.meta.url)) await runCommand(main);
