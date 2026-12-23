import { describe, it, expect, beforeEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  loadMigrationFiles,
  runMigrations,
  getAppliedMigrations,
  applicationTables,
  migrationChecksum,
  planMigrations,
  resolveMigrationTarget,
  sqlForDatabase,
  DatabaseExecutor,
} from './migrate';

const __filename = fileURLToPath(import.meta.url);
const migrationsDir = path.resolve(path.dirname(__filename), '../infrastructure/db/migrations');

describe('Database Initial Migration (TASK-006)', () => {
  it('001_initial_schema.sql migration file exists in infrastructure/db/migrations', () => {
    const migrationPath = path.join(migrationsDir, '001_initial_schema.sql');
    expect(fs.existsSync(migrationPath)).toBe(true);
  });

  it('001_initial_schema.sql contains DDL for users, projects, and project_members tables', () => {
    const migrationPath = path.join(migrationsDir, '001_initial_schema.sql');
    const sql = fs.readFileSync(migrationPath, 'utf-8');

    // Verify auth.users link and schemas
    expect(sql).toContain('CREATE SCHEMA IF NOT EXISTS auth;');
    expect(sql).toContain('auth.users');

    // Verify public.users table
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.users');
    expect(sql).toContain('auth_user_id');
    expect(sql).toContain('REFERENCES auth.users(id)');

    // Verify public.projects table
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.projects');
    expect(sql).toContain('owner_id');
    expect(sql).toContain('REFERENCES public.users(id)');

    // Verify public.project_members table & check constraint
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.project_members');
    expect(sql).toContain("role IN ('owner', 'editor', 'viewer')");
    expect(sql).toContain('uq_project_members_project_user');
  });

  describe('Workspaces & Repositories Migration (TASK-009)', () => {
    it('002_workspaces_repos.sql migration file exists in infrastructure/db/migrations', () => {
      const migrationPath = path.join(migrationsDir, '002_workspaces_repos.sql');
      expect(fs.existsSync(migrationPath)).toBe(true);
    });

    it('002_workspaces_repos.sql contains DDL for workspaces and repositories tables', () => {
      const migrationPath = path.join(migrationsDir, '002_workspaces_repos.sql');
      const sql = fs.readFileSync(migrationPath, 'utf-8');

      // Verify public.workspaces table
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.workspaces');
      expect(sql).toContain('REFERENCES public.projects(id) ON DELETE CASCADE');

      // Verify public.repositories table
      expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.repositories');
      expect(sql).toContain(
        'uq_repositories_project_owner_repo UNIQUE (project_id, owner_name, repo_name)'
      );
    });
  });

  describe('Migration Runner (scripts/migrate.ts)', () => {
    let executedQueries: Array<{ sql: string; params?: unknown[] }>;
    let appliedMigrations: Set<string>;
    let mockDb: DatabaseExecutor;

    beforeEach(() => {
      executedQueries = [];
      appliedMigrations = new Set();

      mockDb = {
        query: async (sql: string, params?: unknown[]) => {
          executedQueries.push({ sql, params });

          if (sql.includes('SELECT name FROM public.schema_migrations')) {
            return Array.from(appliedMigrations).map((name) => ({ name }));
          }

          if (sql.includes('INSERT INTO public.schema_migrations')) {
            if (Array.isArray(params) && typeof params[0] === 'string') {
              appliedMigrations.add(params[0]);
            } else {
              const match = sql.match(/VALUES \('([^']+)'\)/);
              if (match && match[1]) {
                appliedMigrations.add(match[1]);
              }
            }
          }

          return { rows: [] };
        },
      };
    });

    it('loads all migration files (001 through 010) in order', () => {
      const files = loadMigrationFiles(migrationsDir);
      expect(files.length).toBeGreaterThanOrEqual(10);
      expect(files[0]?.name).toBe('001_initial_schema.sql');
      expect(files.some((f) => f.name === '008_github_oauth_tokens.sql')).toBe(true);
      const security = files.find((f) => f.name === '009_enable_row_level_security.sql');
      expect(security?.sql).toContain('ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY');
      expect(security?.sql).toContain(
        'ALTER TABLE public.github_oauth_tokens ENABLE ROW LEVEL SECURITY'
      );
    });

    it('executes unapplied migrations and records them via parameterized insert', async () => {
      const result = await runMigrations(mockDb, migrationsDir);

      expect(result.applied).toContain('001_initial_schema.sql');
      expect(result.applied).toContain('002_workspaces_repos.sql');
      expect(result.applied).toContain('008_github_oauth_tokens.sql');
      expect(result.applied).toContain('009_enable_row_level_security.sql');
      expect(result.skipped).toHaveLength(0);

      const insertQuery = executedQueries.find((q) =>
        q.sql.includes('INSERT INTO public.schema_migrations')
      );
      expect(insertQuery?.sql).toContain('$1');
      expect(insertQuery?.params).toEqual([
        '001_initial_schema.sql',
        migrationChecksum(loadMigrationFiles(migrationsDir)[0].sql),
      ]);

      const currentApplied = await getAppliedMigrations(mockDb);
      expect(currentApplied.has('001_initial_schema.sql')).toBe(true);
      expect(currentApplied.has('002_workspaces_repos.sql')).toBe(true);
      expect(currentApplied.has('008_github_oauth_tokens.sql')).toBe(true);
    });

    it('skips already applied migrations on subsequent runs', async () => {
      // First run
      await runMigrations(mockDb, migrationsDir);

      // Second run
      const result2 = await runMigrations(mockDb, migrationsDir);
      expect(result2.applied).toHaveLength(0);
      expect(result2.skipped).toContain('001_initial_schema.sql');
      expect(result2.skipped).toContain('002_workspaces_repos.sql');
    });

    it('rolls back and stops when one migration fails', async () => {
      const failing: DatabaseExecutor = {
        query: async (sql, params) => {
          if (sql.includes('CREATE TABLE IF NOT EXISTS public.repositories')) {
            throw new Error('fixture failure');
          }
          return mockDb.query(sql, params);
        },
      };
      await expect(runMigrations(failing, migrationsDir)).rejects.toThrow(
        '002_workspaces_repos.sql failed and was rolled back'
      );
      expect([...appliedMigrations]).toEqual(['001_initial_schema.sql']);
      expect(executedQueries.at(-2)?.sql).toBe('ROLLBACK;');
      expect(executedQueries.at(-1)?.sql).toContain('pg_advisory_unlock');
    });
  });

  describe('Existing and new databases', () => {
    const files = loadMigrationFiles(migrationsDir);
    const database = (
      ledger: Array<{ name: string; checksum?: string | null }> | null,
      auth = true
    ): DatabaseExecutor => ({
      query: async (sql) => ({
        rows: sql.includes('to_regclass')
          ? [{ ledger: ledger && 'schema_migrations', checksum: true, auth: auth && 'auth.users' }]
          : (ledger ?? []),
      }),
    });

    it('keeps the 001 file that databases have already recorded', () => {
      // Changing this file would make its recorded history untrue. Add a new migration instead.
      expect(migrationChecksum(files[0].sql)).toBe(
        'ad589d47864f7454ebebc3ef1b7c668ac843c304e73f6a02e68ecd7f3297560e'
      );
    });

    it('leaves out only the auth statements, and only where auth.users exists', () => {
      expect(sqlForDatabase(files[0], false)).toBe(files[0].sql);
      const managed = sqlForDatabase(files[0], true);
      expect(managed).not.toMatch(/CREATE (SCHEMA|TABLE) IF NOT EXISTS auth\b/);
      expect(managed).toContain('REFERENCES auth.users(id)');
      expect(managed.length).toBe(files[0].sql.replaceAll('\r\n', '\n').length - 140);
      expect(sqlForDatabase(files[1], true)).toBe(files[1].sql);
      expect(() => sqlForDatabase({ name: files[0].name, sql: 'SELECT 1;' }, true)).toThrow();
    });

    it('plans from the ledger that development has: 001 to 007 without checksums', async () => {
      const ledger = files.slice(0, 7).map(({ name }) => ({ name, checksum: null }));
      const plan = await planMigrations(database(ledger), files);
      expect(plan.applied).toHaveLength(7);
      expect(plan.pending).toEqual([
        '008_github_oauth_tokens.sql',
        '009_enable_row_level_security.sql',
        '010_data_api_grants.sql',
        '011_durable_runs_and_decisions.sql',
        '012_agent_operations.sql',
      ]);
      expect((await planMigrations(database(null), files)).pending).toHaveLength(files.length);
    });

    it('stops for an unknown migration or a file that changed after it was applied', async () => {
      await expect(
        planMigrations(database([{ name: '099_other.sql', checksum: null }]), files)
      ).rejects.toThrow('not in this commit: 099_other.sql');
      await expect(
        planMigrations(database([{ name: files[0].name, checksum: 'other' }]), files)
      ).rejects.toThrow('changed after they were applied: 001_initial_schema.sql');
    });

    it('gives every table row-level security and grants, in both copies of the schema', () => {
      const tables = applicationTables(files);
      expect(tables).toHaveLength(15);
      const all = fs.readFileSync(path.join(migrationsDir, '../all_migrations.sql'), 'utf-8');
      const sql = files.map((file) => file.sql).join('\n');
      const grants = files.find((file) => file.name === '010_data_api_grants.sql')!.sql;
      for (const table of tables) {
        const rls = `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`;
        expect(sql).toContain(rls);
        expect(all).toContain(rls);
        if (new RegExp(`public\\.${table}\\b`).test(grants)) continue;
        // A table from after migration 010 brings its own permissions.
        expect(sql).toContain(
          `GRANT SELECT, INSERT, UPDATE, DELETE ON public.${table} TO service_role;`
        );
        expect(sql).toContain(`REVOKE ALL ON public.${table} FROM %I`);
      }
      for (const { name } of files) expect(all).toContain(`('${name}')`);
      for (const { sql: repeated } of files.slice(9))
        expect(all.replaceAll('\r\n', '\n')).toContain(
          repeated.replaceAll('\r\n', '\n').split('\n').slice(2).join('\n').trim()
        );
    });
  });

  describe('Migration target', () => {
    const ref = 'abcdefghijklmnopqrst';
    const hosted = `postgresql://postgres:fixture@db.${ref}.supabase.co:5432/postgres`;
    const local = 'postgresql://postgres:fixture@127.0.0.1:5432/covibe';
    const resolve = (args: string[], env = {}, dotEnv = {}) =>
      resolveMigrationTarget(args, env, dotEnv);

    it('needs an environment and, for development, the typed project reference', () => {
      expect(() => resolve([], { DATABASE_URL: hosted })).toThrow('Choose the environment');
      expect(() => resolve(['--target=development'], {}, { DATABASE_URL: hosted })).toThrow(
        '--project-ref'
      );
      const args = ['--target=development', `--project-ref=${ref}`];
      expect(resolve(args, {}, { DATABASE_URL: hosted }).name).toBe(ref);
      expect(() => resolve(args, {}, {})).toThrow('Missing DATABASE_URL');
    });

    it('refuses another project, and production or staging by name', () => {
      const other = '--project-ref=zyxwvutsrqponmlkjihg';
      expect(() => resolve(['--target=development', other], { DATABASE_URL: hosted })).toThrow(
        'does not belong to the project'
      );
      for (const target of ['production', 'staging']) {
        expect(() => resolve([`--target=${target}`], { DATABASE_URL: hosted })).toThrow();
      }
    });

    it('keeps local runs on this computer and never reads .env for them', () => {
      expect(resolve(['--target=local'], { DATABASE_URL: local }).environment).toBe('local');
      expect(() => resolve(['--target=local'], { DATABASE_URL: hosted })).toThrow(
        'this computer only'
      );
      expect(() => resolve(['--target=local'], {}, { DATABASE_URL: hosted })).toThrow(
        'Missing DATABASE_URL'
      );
    });
  });
});
