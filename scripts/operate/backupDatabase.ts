import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mismatch } from '../lib/guard.ts';
import {
  loadMigrationFiles,
  migrationsDir,
  planMigrations,
  runMigrations,
  verifySchema,
} from '../migrate.ts';

export interface Database {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}
export interface SavedTable {
  rows: number;
  /** The rows as PostgreSQL wrote them. Parsing would round large numbers. */
  json: string;
  fingerprint: string;
}
interface Column {
  name: string;
  type: string;
  /** How the database computes the column itself, or null. */
  computed: string | null;
}
export interface SavedDatabase {
  migrations: string[];
  tables: Record<string, SavedTable>;
  /** The form of the account tables. Supabase owns them, so no migration describes them. */
  accounts: Record<string, Column[]>;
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

async function columnsOf(db: Database, table: string): Promise<Column[]> {
  const { rows } = await db.query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
       CASE WHEN a.attgenerated <> '' THEN pg_get_expr(d.adbin, d.adrelid) END AS computed
     FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
    [quote(table)]
  );
  return rows;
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
    const accounts: SavedDatabase['accounts'] = {};
    for (const table of ACCOUNTS) if (tables[table]) accounts[table] = await columnsOf(db, table);
    return { migrations: rows.map(({ name }) => name), tables, accounts };
  } finally {
    await db.query('ROLLBACK');
  }
}

/** True if every saved value is there. The new project may have more columns, in another order. */
function sameAccounts(saved: string, restored: string): boolean {
  const byId = new Map(JSON.parse(restored).map((row: any) => [row.id, row]));
  return JSON.parse(saved).every((row: any) =>
    Object.entries(row).every(
      ([name, value]) => JSON.stringify((byId.get(row.id) as any)?.[name]) === JSON.stringify(value)
    )
  );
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
      const { rows: expected = 0, json = '[]', fingerprint } = saved.tables[table] ?? {};
      if (!expected) continue;
      const columns = await columnsOf(db, table);
      const inBackup = Object.keys(JSON.parse(json)[0]);
      const lost = inBackup.filter((name) => !columns.some((column) => column.name === name));
      if (lost.length) throw mismatch(`${table} has no column ${lost.join(', ')}`);
      const names = columns
        .filter(({ name, computed }) => !computed && inBackup.includes(name))
        .map(({ name }) => `"${name.replaceAll('"', '""')}"`)
        .join(', ');
      await db.query(
        `INSERT INTO ${quote(table)} (${names})
         SELECT ${names} FROM json_populate_recordset(NULL::${quote(table)}, $1::json)`,
        [json]
      );
      const restored = await readTable(db, table);
      const same = ACCOUNTS.includes(table)
        ? sameAccounts(json, restored.json)
        : restored.fingerprint === fingerprint;
      if (restored.rows !== expected || !same)
        throw mismatch(`${table} was not restored completely. Nothing was changed`);
      count += restored.rows;
    }
    await db.query('COMMIT');
    // Row-level security and the permissions come with later migrations, which check them too.
    if (!pending.length) await verifySchema(db, files);
    return count;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

/** Restores into an empty throwaway database that gets the same account tables and migrations. */
export async function restoreForCheck(db: Database, saved: SavedDatabase): Promise<number> {
  await db.query('DROP TABLE auth.users');
  for (const [table, columns] of Object.entries(saved.accounts)) {
    const lines = columns.map(
      ({ name, type, computed }) =>
        `"${name.replaceAll('"', '""')}" ${type}` +
        (computed ? ` GENERATED ALWAYS AS (${computed}) STORED` : '')
    );
    await db.query(`CREATE TABLE ${quote(table)} (${lines.join(', ')}, PRIMARY KEY (id))`);
  }
  // An older backup needs exactly the migrations that it had.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-migrations-'));
  try {
    for (const name of saved.migrations) {
      if (!fs.existsSync(path.join(migrationsDir, path.basename(name))))
        throw mismatch(`This version of the code does not have the migration ${name}`);
      fs.copyFileSync(path.join(migrationsDir, path.basename(name)), path.join(dir, name));
    }
    await runMigrations(db, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return restoreDatabase(db, saved);
}
