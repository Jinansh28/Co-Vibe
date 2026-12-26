import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { missing } from './guard.ts';

/** The limits of a new Supabase project: another role owns `auth`, and public tables get no grants. */
const SUPABASE_LIKE = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE ROLE supabase_auth_admin NOLOGIN;
  CREATE ROLE migrator LOGIN PASSWORD '{{password}}' CREATEROLE;
`;
const SUPABASE_LIKE_DATABASE = `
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
  if (result.status !== 0) throw missing('Docker is not available for the throwaway database');
  return result.stdout.trim();
}

export interface Session {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
  end(): Promise<void>;
}
export interface ThrowawayServer {
  connect(user: string, database: string): Promise<Session>;
  /** Creates a database as the superuser. The roles exist once for the whole server. */
  create(name: string, kind: 'plain' | 'supabase'): Promise<Session>;
}

/** Runs `work` with a local PostgreSQL in memory, and removes it afterwards. */
export async function withThrowawayServer<T>(
  work: (server: ThrowawayServer) => Promise<T>
): Promise<T> {
  const { Client } = (await import('pg')).default;
  const password = randomBytes(16).toString('hex');
  const id = docker([
    ...['run', '--detach', '--rm', '--publish', '127.0.0.1::5432'],
    ...['--tmpfs', '/var/lib/postgresql/data', '--env', `POSTGRES_PASSWORD=${password}`],
    'postgres:17-alpine',
  ]);
  const clients: Session[] = [];
  try {
    const port = Number(docker(['port', id, '5432/tcp']).split('\n')[0].split(':').pop());
    const connect = async (user: string, database: string): Promise<Session> => {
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
    let roles = false;
    return await work({
      connect,
      async create(name, kind) {
        const setup = await connect('postgres', 'postgres');
        await setup.query(`CREATE DATABASE ${name}`);
        await setup.end();
        const admin = await connect('postgres', name);
        if (kind === 'supabase') {
          if (!roles) await admin.query(SUPABASE_LIKE.replace('{{password}}', password));
          roles = true;
          await admin.query(SUPABASE_LIKE_DATABASE);
        }
        return admin;
      },
    });
  } finally {
    await Promise.allSettled(clients.map((client) => client.end()));
    docker(['stop', '--time', '1', id]);
  }
}
