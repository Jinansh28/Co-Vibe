import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GuardError, runCommand, selectEnvironment } from './lib/guard.ts';
import { withThrowawayServer } from './lib/throwawayDatabase.ts';
import {
  loadMigrationFiles,
  migrationsDir,
  planMigrations,
  runMigrations,
  verifySchema,
  type DatabaseExecutor,
} from './migrate.ts';
import {
  readDatabase,
  restoreDatabase,
  restoreForCheck,
  type Database,
  type SavedDatabase,
} from './operate/backupDatabase.ts';
import { firstWorkspaceId } from '../apps/api/src/services/firstWorkspace.ts';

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

/**
 * The rules of migration 012 in a real database, as the Worker's role `db`. Only `admin` can create
 * people who sign in. `connect` opens another session of the Worker, because a cancellation and a
 * start have to meet at the same moment.
 */
async function checkOperations(
  admin: DatabaseExecutor,
  db: DatabaseExecutor,
  connect: () => Promise<DatabaseExecutor>
): Promise<void> {
  const one = async (sql: string, params: unknown[] = [], session = db) =>
    ((await session.query(sql, params)) as { rows: Array<Record<string, any>> }).rows[0];
  const people: string[] = [];
  for (const name of ['one', 'two']) {
    const { id } = await one(
      'INSERT INTO auth.users (email) VALUES ($1) RETURNING id',
      [`${name}@example.invalid`],
      admin
    );
    await db.query(
      'INSERT INTO public.users (auth_user_id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [id, `${name}@example.invalid`]
    );
    people.push(id);
  }
  const [person, other] = people;
  const owner = await one('SELECT id FROM public.users WHERE auth_user_id = $1', [person]);
  const project = await one(
    "INSERT INTO public.projects (owner_id, name) VALUES ($1, 'Rehearsal') RETURNING id",
    [owner.id]
  );
  const workspace = await one(
    "INSERT INTO public.workspaces (project_id, name) VALUES ($1, 'Rehearsal') RETURNING id",
    [project.id]
  );
  const task = await one(
    "INSERT INTO public.agent_tasks (workspace_id, prompt, status) VALUES ($1, 'Rehearsal', 'planning') RETURNING id",
    [workspace.id]
  );
  const newRun = async () =>
    (
      await one(
        "INSERT INTO public.agent_runs (task_id, status, started_by) VALUES ($1, 'running', $2) RETURNING id",
        [task.id, person]
      )
    ).id as string;
  const insert = (run: string, by = person, status = 'pending') =>
    one(
      `INSERT INTO public.agent_operations
        (id, workspace_id, task_id, run_id, requested_by, runtime_id, proposal, digest, category, status, expires_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'runtime', '{"command":["npm","test"]}', repeat('a', 64), 'code', $5, NOW() + INTERVAL '9 days')
       RETURNING id, expires_at - created_at = INTERVAL '30 minutes' AS limited`,
      [workspace.id, task.id, run, by, status]
    );
  const move = (id: string, change: string, session = db) =>
    session.query(`UPDATE public.agent_operations SET ${change} WHERE id = $1`, [id]);
  const approve = (id: string) => move(id, `status = 'approved', decided_by = '${person}'`);
  const claim = (id: string, session = db) =>
    move(id, "status = 'executing', claim_id = gen_random_uuid()", session);
  const refused = async (work: Promise<unknown>, message: string, code = 'CVOP1') =>
    expectation(
      await work.then(
        () => false,
        (err: { code?: string }) => err.code === code
      ),
      `operations: ${message}`
    );

  const run = await newRun();
  await refused(insert(run, other), 'a run of somebody else is refused');
  await refused(insert(run, person, 'approved'), 'nothing starts as approved');
  const first = await insert(run);
  expectation(first.limited, 'operations: the database sets the 30 minutes itself');
  await refused(insert(run), 'a run has one open operation', '23505');
  await refused(claim(first.id), 'nothing starts without an approval');
  await refused(
    move(first.id, `status = 'approved', decided_by = '${other}'`),
    'nobody else can approve'
  );
  await refused(
    move(first.id, `proposal = '{"command":["other"]}'`),
    'a saved command cannot be changed'
  );
  await approve(first.id);
  const { start } = await one(
    `SELECT expires_at - clock_timestamp() BETWEEN INTERVAL '100 seconds' AND INTERVAL '2 minutes'
       AS start FROM public.agent_operations WHERE id = $1`,
    [first.id]
  );
  expectation(start, 'operations: an approval is valid for two minutes');
  await refused(
    move(first.id, `status = 'executing', claim_id = gen_random_uuid(), digest = repeat('b', 64)`),
    'an approval is not valid for another digest'
  );
  await claim(first.id);
  await refused(claim(first.id), 'an approval starts one time');
  await refused(approve(first.id), 'a started operation cannot be approved again');
  await move(first.id, "status = 'succeeded', exit_code = 0");
  await refused(move(first.id, "status = 'failed'"), 'a result cannot be changed');

  // A cancellation that is not committed yet, and a start that arrives now.
  for (const order of ['cancellation', 'start'] as const) {
    const racing = await newRun();
    const { id } = await insert(racing);
    await approve(id);
    const cancel = 'UPDATE public.agent_runs SET cancel_requested_at = NOW() WHERE id = $1';
    const second = await connect();
    await second.query('BEGIN');
    if (order === 'cancellation') {
      await second.query(cancel, [racing]);
      const late = claim(id);
      late.catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 300));
      await second.query('COMMIT');
      await refused(late, 'a start waits for a cancellation that was first, and is refused');
    } else {
      await claim(id, second);
      const later = db.query(cancel, [racing]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await second.query('COMMIT');
      await later;
      const { status } = await one('SELECT status FROM public.agent_operations WHERE id = $1', [
        id,
      ]);
      expectation(
        status === 'executing',
        'operations: a cancellation after a start sees a started operation'
      );
    }
  }

  const { count } = await one(
    `SELECT count(*)::int AS count FROM public.audit_logs
     WHERE target_id = $1 AND event_type LIKE 'agent_operation.%'`,
    [first.id]
  );
  expectation(count === 4, 'operations: every step of an operation is in the audit log');
}

/**
 * BUG-049 needs the database itself to refuse a second first workspace. Each session is another
 * request of the Worker, and none of them can see a workspace that is not committed yet.
 */
async function checkFirstWorkspace(connect: () => Promise<DatabaseExecutor>): Promise<void> {
  const sessions = await Promise.all(Array.from({ length: 8 }, connect));
  const [one, two] = sessions;
  const rows = async (session: DatabaseExecutor, sql: string, params: unknown[]) =>
    ((await session.query(sql, params)) as { rows: Array<{ id: string }> }).rows;
  const [owner] = await rows(one, 'SELECT id FROM public.users LIMIT 1', []);
  const newProject = async () =>
    (
      await rows(
        one,
        "INSERT INTO public.projects (owner_id, name) VALUES ($1, 'First visit') RETURNING id",
        [owner.id]
      )
    )[0].id;
  const saved = (session: DatabaseExecutor, project: string) =>
    rows(session, 'SELECT id FROM public.workspaces WHERE project_id = $1', [project]);
  const create = (session: DatabaseExecutor, project: string) =>
    rows(
      session,
      "INSERT INTO public.workspaces (id, project_id, name) VALUES ($1, $2, 'Main') RETURNING id",
      [firstWorkspaceId(project), project]
    ).then(
      () => 'created',
      (err: { code?: string }) => err.code
    );

  for (const end of ['COMMIT', 'ROLLBACK'] as const) {
    const project = await newProject();
    await one.query('BEGIN');
    await create(one, project);
    const unseen = (await saved(two, project)).length === 0;
    let answered = false;
    const second = create(two, project).finally(() => (answered = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expectation(unseen && !answered, 'first workspace: a second visit waits for the first one');
    await one.query(end);
    const result = await second;
    const found = await saved(two, project);
    expectation(
      found.length === 1 &&
        found[0].id === firstWorkspaceId(project) &&
        result === (end === 'COMMIT' ? '23505' : 'created'),
      end === 'COMMIT'
        ? 'first workspace: then it is refused, and finds the saved one'
        : 'first workspace: it creates the workspace itself if the first one was not saved'
    );
  }

  const project = await newProject();
  const results = await Promise.all(sessions.map((session) => create(session, project)));
  expectation(
    results.filter((result) => result === 'created').length === 1 &&
      results.filter((result) => result === '23505').length === sessions.length - 1 &&
      (await saved(one, project)).length === 1,
    `first workspace: ${sessions.length} visits at the same moment save one`
  );
}

/** The backup of the owner, with every kind of row that the checks above left behind. */
async function checkBackup(source: Database, target: Database, local: Database): Promise<void> {
  // Supabase has more account columns, some of them computed, and a second table.
  await source.query(`
    ALTER TABLE auth.users ADD COLUMN encrypted_password varchar(255), ADD COLUMN email_confirmed_at timestamptz,
      ADD COLUMN phone_confirmed_at timestamptz, ADD COLUMN raw_app_meta_data jsonb,
      ADD COLUMN confirmed_at timestamptz GENERATED ALWAYS AS (LEAST(email_confirmed_at, phone_confirmed_at)) STORED;
    UPDATE auth.users SET encrypted_password = 'made-up hash', email_confirmed_at = now(),
      raw_app_meta_data = '{"provider": "email"}';
    CREATE TABLE auth.identities (provider_id text, user_id uuid, identity_data jsonb, id uuid PRIMARY KEY,
      email text GENERATED ALWAYS AS (lower(identity_data ->> 'email')) STORED);
    INSERT INTO auth.identities SELECT id::text, id, json_build_object('email', email), id FROM auth.users`);
  const saved = await readDatabase(source);
  const refused = (message: string) =>
    restoreDatabase(target, saved).then(
      () => expectation(false, message),
      () => expectation(true, message)
    );
  await refused('backup: a restore needs the migrations first');
  const checked = await restoreForCheck(local, saved);
  expectation(
    isSame(saved, await readDatabase(local)),
    `backup: the check restores ${checked} rows`
  );
  await runMigrations(target, migrationsDir);
  await refused('backup: a database that lacks columns of the accounts is refused');
  await target.query('DROP TABLE auth.users CASCADE');
  await target.query(`
    CREATE TABLE auth.users (email text, id uuid PRIMARY KEY, added_later text, raw_app_meta_data jsonb,
      encrypted_password varchar(255), email_confirmed_at timestamptz, phone_confirmed_at timestamptz,
      confirmed_at timestamptz GENERATED ALWAYS AS (LEAST(email_confirmed_at, phone_confirmed_at)) STORED);
    CREATE TABLE auth.identities (provider_id text, user_id uuid, identity_data jsonb, id uuid PRIMARY KEY,
      email text GENERATED ALWAYS AS (lower(identity_data ->> 'email')) STORED)`);
  const rows = await restoreDatabase(target, saved);
  const again = await readDatabase(target);
  expectation(
    rows > 10 && isSame(saved, again, 'auth.users'),
    `backup: all ${rows} rows come back unchanged, with sign-in accounts and audit records`
  );
  await refused('backup: a restore never writes into a database that is in use');
}

/** The development project has only the first seven migrations, from before the rules of 009. */
async function checkOlderBackup(source: Database, local: Database): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-older-'));
  try {
    for (const { name } of loadMigrationFiles(migrationsDir).slice(0, 7))
      fs.copyFileSync(path.join(migrationsDir, name), path.join(dir, name));
    await runMigrations(source, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await source.query(`WITH person AS (INSERT INTO auth.users (email) VALUES ('old@example.invalid') RETURNING id)
    INSERT INTO public.users (auth_user_id, email) SELECT id, 'old@example.invalid' FROM person`);
  const saved = await readDatabase(source);
  const rows = await restoreForCheck(local, saved);
  expectation(
    rows === 2 && isSame(saved, await readDatabase(local)),
    'backup: a database with older migrations can be saved and checked'
  );
}

/** The restore itself compares `other`, whose columns are in another order there. */
const isSame = (one: SavedDatabase, two: SavedDatabase, other?: string) =>
  Object.keys(one.tables).length === Object.keys(two.tables).length &&
  Object.entries(one.tables).every(
    ([name, { rows, fingerprint }]) =>
      two.tables[name]?.rows === rows &&
      (name === other || two.tables[name].fingerprint === fingerprint)
  );

await runCommand(async () => {
  selectEnvironment(process.argv.slice(2), ['local']);
  await withThrowawayServer(async ({ connect, create }) => {
    const files = loadMigrationFiles(migrationsDir);

    // Roles are shared by the whole server, so the plain database must come before they exist.
    for (const kind of ['plain', 'supabase'] as const) {
      const admin = await create(kind, kind);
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
        await admin.query('RESET ROLE');
        const asServer = async () => {
          const session = await connect('postgres', kind);
          await session.query('SET ROLE service_role');
          return { query: (sql: string, params?: unknown[]) => session.query(sql, params) };
        };
        await checkOperations(admin, await asServer(), asServer);
        await checkFirstWorkspace(asServer);
        await checkBackup(
          admin,
          await create('restored', 'supabase'),
          await create('checked', 'supabase')
        );
        await checkOlderBackup(
          await create('older', 'supabase'),
          await create('older_checked', 'supabase')
        );
        await client.end();
      }
      await admin.end();
    }
  });
});
