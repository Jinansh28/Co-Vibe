import fs from 'node:fs';
import { mismatch, missing, requireVar, showTarget, confirmTarget } from '../lib/guard.ts';
import type { StagingManifest } from '../lib/manifest.ts';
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

/** Reads STAGING_DATABASE_URL only. No other name and no settings file is a fallback. */
export function resolveStagingDatabase(manifest: StagingManifest, env: Vars): DatabaseTarget {
  for (const name of ['DATABASE_URL', 'POSTGRES_URL']) {
    if (env[name]) console.warn(`Ignoring ${name}. Staging uses STAGING_DATABASE_URL only`);
  }
  const target = parseDatabaseUrl(requireVar(env, 'STAGING_DATABASE_URL'));
  const { projectRef, poolerHost } = manifest.supabase;
  const pooler = new RegExp(`^${poolerHost.replaceAll('.', '\\.')}$`);
  if (!isSupabaseProject(target, projectRef, pooler)) {
    throw mismatch('STAGING_DATABASE_URL does not belong to the staging project');
  }
  if (!target.password) throw missing('STAGING_DATABASE_URL has no password');
  return target;
}

export async function migrateStaging(
  manifest: StagingManifest,
  mode: 'plan' | 'migrate',
  env: Vars = process.env
): Promise<void> {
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
    const db: DatabaseExecutor = { query: (sql, params) => client.query(sql, params) };
    const files = loadMigrationFiles(migrationsDir);
    if (mode === 'plan') await db.query('SET default_transaction_read_only = on;');
    const plan = await planMigrations(db, files);
    if (!plan.managedAuth) throw mismatch('This database has no Supabase auth.users table');
    showTarget('Staging database', {
      environment: manifest.environment,
      project: manifest.supabase.projectRef,
      region: manifest.supabase.region,
      host: target.host,
      applied: plan.applied.join(', ') || 'none',
      pending: plan.pending.join(', ') || 'none',
    });
    if (mode === 'migrate' && plan.pending.length) {
      await confirmTarget(manifest.supabase.projectRef, { env });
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
