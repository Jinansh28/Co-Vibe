import fs from 'node:fs';
import { mismatch, missing, requireVar, settingName, showTarget } from '../lib/guard.ts';
import { confirmChange, type Manifest } from '../lib/manifest.ts';
import {
  isSupabaseProject,
  loadMigrationFiles,
  migrationsDir,
  parseDatabaseUrl,
  planMigrations,
  runMigrations,
  verifySchema,
  type DatabaseExecutor,
  type DatabaseTarget,
} from '../migrate.ts';

type Vars = Record<string, string | undefined>;

/** Reads the address of this environment only. No other name and no settings file is a fallback. */
export function resolveHostedDatabase(manifest: Manifest, env: Vars): DatabaseTarget {
  const setting = settingName(manifest.environment, 'DATABASE_URL');
  for (const name of ['DATABASE_URL', 'POSTGRES_URL']) {
    if (env[name]) console.warn(`Ignoring ${name}. This command uses ${setting} only`);
  }
  const target = parseDatabaseUrl(requireVar(env, setting));
  const { projectRef, poolerHost } = manifest.supabase;
  const pooler = new RegExp(`^${poolerHost.replaceAll('.', '\\.')}$`);
  if (!isSupabaseProject(target, projectRef, pooler)) {
    throw mismatch(`${setting} does not belong to the ${manifest.environment} project`);
  }
  if (!target.password) throw missing(`${setting} has no password`);
  return target;
}

export async function migrateHosted(
  manifest: Manifest,
  mode: 'plan' | 'migrate',
  env: Vars = process.env
): Promise<void> {
  const target = resolveHostedDatabase(manifest, env);
  const caSetting = settingName(manifest.environment, 'DATABASE_CA_FILE');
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
    const db: DatabaseExecutor = { query: (sql, params) => client.query(sql, params) };
    const files = loadMigrationFiles(migrationsDir);
    if (mode === 'plan') await db.query('SET default_transaction_read_only = on;');
    const plan = await planMigrations(db, files);
    if (!plan.managedAuth) throw mismatch('This database has no Supabase auth.users table');
    showTarget('Hosted database', {
      environment: manifest.environment,
      project: manifest.supabase.projectRef,
      region: manifest.supabase.region,
      host: target.host,
      applied: plan.applied.join(', ') || 'none',
      pending: plan.pending.join(', ') || 'none',
    });
    if (mode === 'migrate' && plan.pending.length) {
      await confirmChange(manifest, manifest.supabase.projectRef, { env });
      const result = await runMigrations(db, migrationsDir);
      console.log(`Applied: ${result.applied.join(', ')}`);
    }
    if (mode === 'migrate' || !plan.pending.length) {
      await verifySchema(db, files);
      console.log('Tables, row-level security and permissions are correct');
    }
  } finally {
    await client.end();
  }
}
