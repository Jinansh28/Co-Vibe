import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { GuardError, missing, runCommand, selectEnvironment } from './lib/guard.ts';
import {
  loadMigrationFiles,
  migrationsDir,
  planMigrations,
  runMigrations,
  verifySchema,
  type DatabaseExecutor,
} from './migrate.ts';

/**
 * Runs every migration against a throwaway local PostgreSQL that copies the limits of a new
 * Supabase project: the auth schema belongs to another role, and public tables get no grants.
 */
const SUPABASE_LIKE = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE ROLE supabase_auth_admin NOLOGIN;
  CREATE ROLE migrator LOGIN PASSWORD '{{password}}' CREATEROLE;
  CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
  SET ROLE supabase_auth_admin;
  CREATE TABLE auth.users (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email TEXT);
  RESET ROLE;
  GRANT USAGE ON SCHEMA auth TO migrator;
  GRANT SELECT, REFERENCES ON auth.users TO migrator;
  GRANT ALL ON SCHEMA public TO migrator WITH GRANT OPTION;
  GRANT USAGE ON SCHEMA public TO anon, authenticated;
`;

function docker(args: string[]): string {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 120_000 });
  if (result.status !== 0) throw missing('Docker is not available for the migration rehearsal');
  return result.stdout.trim();
}

function expectation(ok: boolean, message: string): void {
  if (!ok) throw new GuardError('failed', message);
  console.log(`ok  ${message}`);
}

/** Describes the finished database, so a saved log shows what the migrations produced. */
async function showState(db: DatabaseExecutor, kind: string): Promise<void> {
  const tables = (await db.query(`
    SELECT c.relname AS name, c.relrowsecurity AS rls,
      (SELECT count(*)::int FROM information_schema.columns i
        WHERE i.table_schema = 'public' AND i.table_name = c.relname) AS columns,
      COALESCE((SELECT string_agg(DISTINCT a.grantee::regrole::text, ', ')
        FROM aclexplode(c.relacl) a WHERE a.grantee <> c.relowner AND a.grantee <> 0), 'none') AS access
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)) as {
    rows: Array<{ name: string; rls: boolean; columns: number; access: string }>;
  };
  console.log(`${kind}: ${tables.rows.length} tables`);
  for (const row of tables.rows) {
    const rls = row.rls ? 'on' : 'off';
    console.log(
      `    ${row.name}: ${row.columns} columns, row-level security ${rls}, access: ${row.access}`
    );
  }
}

await runCommand(async () => {
  selectEnvironment(process.argv.slice(2), ['local']);
  const { Client } = (await import('pg')).default;
  const password = randomBytes(16).toString('hex');
  const id = docker([
    ...['run', '--detach', '--rm', '--publish', '127.0.0.1::5432'],
    ...['--tmpfs', '/var/lib/postgresql/data', '--env', `POSTGRES_PASSWORD=${password}`],
    'postgres:17-alpine',
  ]);
  const clients: Array<{ end(): Promise<void> }> = [];
  try {
    const port = Number(docker(['port', id, '5432/tcp']).split('\n')[0].split(':').pop());
    const connect = async (user: string, database: string) => {
      for (let attempt = 0; ; attempt++) {
        const client = new Client({ host: '127.0.0.1', port, user, password, database });
        try {
          await client.connect();
          clients.push(client);
          return client;
        } catch (err) {
          if (attempt >= 60) throw err;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    };
    const files = loadMigrationFiles(migrationsDir);

    // Roles are shared by the whole server, so the plain database must come before they exist.
    for (const kind of ['plain', 'supabase'] as const) {
      const setup = await connect('postgres', 'postgres');
      await setup.query(`CREATE DATABASE ${kind}`);
      await setup.end();
      const admin = await connect('postgres', kind);
      if (kind === 'supabase') await admin.query(SUPABASE_LIKE.replace('{{password}}', password));
      const client = kind === 'supabase' ? await connect('migrator', kind) : admin;
      const db: DatabaseExecutor = { query: (sql, params) => client.query(sql, params) };

      if (kind === 'supabase') {
        const original = await client.query(files[0].sql).then(
          () => 'accepted',
          (err: Error) => err.message
        );
        expectation(
          /permission denied for (?:schema auth|database)/.test(original),
          'supabase: the unchanged 001 file is refused, as on a new project'
        );
      }
      const first = await runMigrations(db, migrationsDir);
      for (const name of first.applied) console.log(`    applied ${name}`);
      expectation(first.applied.length === files.length, `${kind}: every migration applied`);
      await verifySchema(db, files);
      expectation(true, `${kind}: tables, row-level security and permissions are correct`);
      const second = await runMigrations(db, migrationsDir);
      expectation(second.applied.length === 0, `${kind}: a second run changes nothing`);
      const plan = await planMigrations(db, files);
      expectation(plan.pending.length === 0, `${kind}: nothing is pending`);
      await showState(db, kind);

      if (kind === 'supabase') {
        await admin.query('SET ROLE service_role');
        await admin.query('SELECT id FROM public.users LIMIT 1');
        await admin.query('RESET ROLE; SET ROLE anon');
        const denied = await admin.query('SELECT id FROM public.users').then(
          () => false,
          (err: Error) => err.message.includes('permission denied')
        );
        expectation(denied, 'supabase: the server role can read and the public role cannot');
        await client.end();
      }
      await admin.end();
    }
  } finally {
    await Promise.allSettled(clients.map((client) => client.end()));
    docker(['stop', '--time', '1', id]);
  }
});
