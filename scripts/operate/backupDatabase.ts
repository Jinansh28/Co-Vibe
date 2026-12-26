import { mismatch } from '../lib/guard.ts';
import { loadMigrationFiles, migrationsDir, planMigrations, verifySchema } from '../migrate.ts';

export interface Database {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}
export interface SavedTable {
  rows: number;
  /** The rows as PostgreSQL wrote them. Parsing would round large numbers. */
  json: string;
  fingerprint: string;
}
export interface SavedDatabase {
  migrations: string[];
  tables: Record<string, SavedTable>;
}

const LEDGER = 'public.schema_migrations';
/** Sign-in accounts, with the hashes of their passwords. */
const ACCOUNTS = ['auth.users', 'auth.identities'];

const quote = (table: string) =>
  table
    .split('.')
    .map((part) => `"${part.replaceAll('"', '""')}"`)
    .join('.');

async function existingTables(db: Database): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT schemaname || '.' || tablename AS name FROM pg_tables
     WHERE schemaname = 'public' OR schemaname || '.' || tablename = ANY($1) ORDER BY 1`,
    [ACCOUNTS]
  );
  return rows.map(({ name }) => name).filter((name) => name !== LEDGER);
}

async function readTable(db: Database, table: string): Promise<SavedTable> {
  const { rows } = await db.query(
    `SELECT count(*)::int AS rows, COALESCE(json_agg(t)::text, '[]') AS json,
       md5(COALESCE(string_agg(t::text, E'\\n' ORDER BY t::text), '')) AS fingerprint
     FROM ${quote(table)} t`
  );
  return rows[0];
}

/** Reads all tables at one moment. The transaction cannot write. */
export async function readDatabase(db: Database): Promise<SavedDatabase> {
  await db.query("SET TIME ZONE 'UTC'");
  await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const { rows } = await db.query(`SELECT name FROM ${LEDGER} ORDER BY id`);
    const tables: Record<string, SavedTable> = {};
    for (const table of await existingTables(db)) tables[table] = await readTable(db, table);
    if (!tables['auth.users']) throw mismatch('This database has no sign-in accounts to save');
    return { migrations: rows.map(({ name }) => name), tables };
  } finally {
    await db.query('ROLLBACK');
  }
}

/**
 * Fills a new project that already has the same migrations and nothing else. All or nothing.
 * Triggers stay off, because they would refuse finished operations and write new audit rows.
 */
export async function restoreDatabase(db: Database, saved: SavedDatabase): Promise<number> {
  const files = loadMigrationFiles(migrationsDir);
  const { applied, pending } = await planMigrations(db, files);
  const known = [...applied, ...pending];
  if (saved.migrations.some((name) => !known.includes(name)))
    throw mismatch('The backup is from a newer version of the code');
  if (applied.length !== saved.migrations.length)
    throw mismatch(`Apply exactly these migrations first: ${saved.migrations.join(', ')}`);
  const tables = await existingTables(db);
  const absent = Object.keys(saved.tables).filter((name) => !tables.includes(name));
  if (absent.some((name) => saved.tables[name].rows))
    throw mismatch(`The database has no ${absent.join(', ')}`);
  for (const table of tables) {
    const { rows } = await db.query(`SELECT EXISTS (SELECT 1 FROM ${quote(table)}) AS used`);
    if (rows[0].used) throw mismatch(`${table} is not empty. A backup never replaces data`);
  }

  await db.query("SET TIME ZONE 'UTC'");
  await db.query('BEGIN');
  try {
    await db.query('SET LOCAL session_replication_role = replica');
    let count = 0;
    for (const table of tables) {
      const { rows: expected = 0, json, fingerprint } = saved.tables[table] ?? {};
      if (!expected) continue;
      // Supabase computes some columns of its accounts itself, and may have added others.
      const { rows: columns } = await db.query(
        `SELECT quote_ident(column_name) AS name FROM information_schema.columns
         WHERE table_schema || '.' || table_name = $1 AND is_generated = 'NEVER'
           AND column_name IN (SELECT json_object_keys($2::json -> 0))`,
        [table, json]
      );
      const names = columns.map(({ name }) => name).join(', ');
      await db.query(
        `INSERT INTO ${quote(table)} (${names})
         SELECT ${names} FROM json_populate_recordset(NULL::${quote(table)}, $1::json)`,
        [json]
      );
      const restored = await readTable(db, table);
      const same = ACCOUNTS.includes(table) || restored.fingerprint === fingerprint;
      if (restored.rows !== expected || !same)
        throw mismatch(`${table} was not restored completely. Nothing was changed`);
      count += restored.rows;
    }
    await db.query('COMMIT');
    await verifySchema(
      db,
      files.filter(({ name }) => applied.includes(name))
    );
    return count;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  }
}
