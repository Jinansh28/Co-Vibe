import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type Row = Record<string, any>;
/**
 * `http-500` and `network` fail before the write. `answer-lost` stores it and then drops the
 * connection. `hang` never answers and stores nothing.
 */
export type Failure = 'http-500' | 'network' | 'answer-lost' | 'hang';

export const FAKE_SECRET_KEY = 'sb_secret_local_fixture_0123456789';
export const FAKE_PUBLISHABLE_KEY = 'sb_publishable_local_fixture_0123456789';
export const FAKE_JWT_SECRET = 'local-fixture-user-secret-0123456789';

/** child: [column, parent]. Deleting a parent deletes its children, as in the migrations. */
const PARENTS: Record<string, Array<[string, string]>> = {
  projects: [['owner_id', 'users']],
  project_members: [
    ['project_id', 'projects'],
    ['user_id', 'users'],
  ],
  workspaces: [['project_id', 'projects']],
  repositories: [['project_id', 'projects']],
  agent_tasks: [['workspace_id', 'workspaces']],
  agent_runs: [['task_id', 'agent_tasks']],
  tool_calls: [['run_id', 'agent_runs']],
  change_sets: [
    ['task_id', 'agent_tasks'],
    ['run_id', 'agent_runs'],
  ],
  ai_conversations: [['task_id', 'agent_tasks']],
  agent_operations: [
    ['workspace_id', 'workspaces'],
    ['task_id', 'agent_tasks'],
    ['run_id', 'agent_runs'],
  ],
  audit_logs: [],
  github_oauth_tokens: [['user_id', 'users']],
  users: [],
};
/** The CHECK constraints that a request can violate. */
const ALLOWED: Record<string, Record<string, string[]>> = {
  project_members: { role: ['owner', 'editor', 'viewer'] },
  agent_tasks: {
    status: (
      'created planning executing validating needs_fix awaiting_review accepted rejected ' +
      'failed completed cancelled interrupted'
    ).split(' '),
  },
  change_sets: {
    status: ['pending', 'applying', 'accepted', 'rejected', 'stale', 'conflicted'],
  },
  agent_operations: {
    status:
      'pending denied approved rejected expired cancelled executing succeeded failed stopped unknown'.split(
        ' '
      ),
  },
};

/** Columns that name a person by `users.auth_user_id`. Deleting the person empties them. */
const PERSON: Record<string, string> = { agent_runs: 'started_by', change_sets: 'decided_by' };

/** As in migration 012, a run has one open operation. The triggers of 012 are not simulated. */
const OPEN = ['pending', 'approved', 'executing'];

/** The database refuses a second row with the same values, also if two requests race. */
const UNIQUE: Record<string, string[][]> = {
  users: [['auth_user_id'], ['email']],
  project_members: [['project_id', 'user_id']],
};

/** Times as PostgreSQL returns them. A filter with a time matches in either notation. */
const asStoredTime = (value: unknown) =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:]+\.\d{3}Z$/.test(value)
    ? value.replace('Z', '000+00:00')
    : value;
const storedRow = (row: Row): Row =>
  Object.fromEntries(Object.entries(row).map(([column, value]) => [column, asStoredTime(value)]));

/**
 * A small stand-in for the parts of Supabase that the Worker and the fixture use, over real
 * HTTP. It keeps rows, foreign keys and the constraints above. It is not PostgreSQL: results
 * from it are simulated evidence only.
 */
export async function startFakeSupabase() {
  const accounts = new Map<string, Row>();
  const tables = Object.fromEntries(Object.keys(PARENTS).map((name) => [name, [] as Row[]]));
  let fault: { table: string; methods: string[]; kind: Failure } | undefined;
  /** Requests that the current or last fault made fail. */
  let hits = 0;
  let membershipDelayMs = 0;
  let interruption:
    { table: string; method: string; action: () => Promise<unknown> | void } | undefined;
  let lastUpdate = 0;
  /** Like the `set_updated_at` trigger: every update gives the row a new, later time. */
  const nextUpdate = () => {
    lastUpdate = Math.max(Date.now(), lastUpdate + 1);
    return asStoredTime(new Date(lastUpdate).toISOString());
  };
  /** Method and path of every request, without its query. */
  const requests: string[] = [];

  const token = (id: string, email: string) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: id, email, iat: now, exp: now + 3600 })}`;
    return `${body}.${createHmac('sha256', FAKE_JWT_SECRET).update(body).digest('base64url')}`;
  };

  function remove(table: string, id: string) {
    if (table === 'users') {
      const person = tables.users.find((row) => row.id === id)?.auth_user_id;
      for (const [child, column] of Object.entries(PERSON))
        for (const row of tables[child]) if (row[column] === person) row[column] = null;
      tables.agent_operations = tables.agent_operations.filter(
        ({ requested_by }) => requested_by !== person
      );
    }
    tables[table] = tables[table].filter((row) => row.id !== id);
    for (const [child, links] of Object.entries(PARENTS)) {
      for (const [column, parent] of links) {
        if (parent !== table) continue;
        for (const row of tables[child].filter((item) => item[column] === id))
          remove(child, row.id);
      }
    }
  }

  function violation(table: string, row: Row): Row | undefined {
    if (JSON.stringify(row).includes('\\u0000'))
      return { code: '22P05', message: 'unsupported Unicode escape sequence' };
    for (const [column, parent] of PARENTS[table]) {
      if (row[column] != null && !tables[parent].some((item) => item.id === row[column]))
        return { code: '23503', message: `violates foreign key constraint on ${column}` };
    }
    const person = row[PERSON[table]];
    if (person != null && !tables.users.some((user) => user.auth_user_id === person))
      return { code: '23503', message: `violates foreign key constraint on ${PERSON[table]}` };
    for (const [column, values] of Object.entries(ALLOWED[table] ?? {})) {
      if (row[column] !== undefined && !values.includes(row[column]))
        return { code: '23514', message: `violates check constraint on ${column}` };
    }
    return undefined;
  }

  /** The real owners of the projects that are lent out. */
  const owners = new Map<string, string>();

  type Embed = { name: string; inner: boolean; children: Embed[] };
  function parseEmbeds(select: string): Embed[] {
    const found: Embed[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i <= select.length; i++) {
      if (select[i] === '(') depth++;
      else if (select[i] === ')') depth--;
      else if ((select[i] === ',' || i === select.length) && depth === 0) {
        const part = select.slice(start, i).trim();
        const open = part.indexOf('(');
        if (open > 0) {
          const [name, hint] = part.slice(0, open).trim().split('!');
          found.push({
            name,
            inner: hint === 'inner',
            children: parseEmbeds(part.slice(open + 1, -1)),
          });
        }
        start = i + 1;
      }
    }
    return found;
  }

  const matches = (value: unknown, filter: string) => {
    const [, operator, operand] = filter.match(/^(eq|gt|in|is)\.(.*)$/s) ?? [];
    if (operator === 'gt') return Date.parse(String(value)) > Date.parse(operand);
    if (operator === 'eq')
      return String(value ?? '').toLowerCase() === String(asStoredTime(operand)).toLowerCase();
    if (operator === 'is') return value == null;
    if (operator === 'in')
      return operand
        .slice(1, -1)
        .split(',')
        .map((item) => item.replaceAll('"', ''))
        .includes(String(value));
    throw new Error(`The fake database does not support ${filter}`);
  };

  /** Adds related rows and applies filters such as `projects.workspaces.id`. */
  function expand(table: string, row: Row, embeds: Embed[], filters: Array<[string[], string]>) {
    const result = { ...row };
    for (const [path, filter] of filters)
      if (path.length === 1 && !matches(row[path[0]], filter)) return null;
    for (const embed of embeds) {
      const nested = filters
        .filter(([path]) => path.length > 1 && path[0] === embed.name)
        .map(([path, filter]) => [path.slice(1), filter] as [string[], string]);
      const toOne = PARENTS[table].find(([, parent]) => parent === embed.name);
      const toMany = PARENTS[embed.name]?.find(([, parent]) => parent === table);
      const related = tables[embed.name]
        .filter((item) =>
          toOne ? item.id === row[toOne[0]] : toMany ? item[toMany[0]] === row.id : false
        )
        .map((item) => expand(embed.name, item, embed.children, nested))
        .filter(Boolean);
      if (embed.inner && !related.length) return null;
      result[embed.name] = toOne ? (related[0] ?? null) : related;
    }
    return result;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://fake');
    const method = req.method!;
    requests.push(`${method} ${url.pathname}`);
    let answerLost = false;
    const reply = (status: number, body?: unknown) => {
      if (answerLost) return void req.socket.destroy();
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const server = req.headers.apikey === FAKE_SECRET_KEY;

    if (url.pathname.startsWith('/auth/v1/admin/users')) {
      if (!server) return reply(401, { message: 'Invalid API key' });
      const id = url.pathname.slice('/auth/v1/admin/users/'.length);
      if (fault?.table === 'auth' && fault.methods.includes(method)) {
        hits++;
        return reply(500, { message: 'simulated authentication failure' });
      }
      if (method === 'POST') {
        const account = {
          id: body.id ?? randomUUID(),
          email: body.email,
          password: body.password,
          created_at: new Date().toISOString(),
        };
        accounts.set(account.id, account);
        return reply(200, { ...account, password: undefined });
      }
      if (!id) {
        const page = Number(url.searchParams.get('page') ?? 1);
        const size = Number(url.searchParams.get('per_page') ?? 50);
        const users = [...accounts.values()].slice((page - 1) * size, page * size);
        return reply(200, { users: users.map((user) => ({ ...user, password: undefined })) });
      }
      const account = accounts.get(id);
      if (!account) return reply(404, { code: 404, error_code: 'user_not_found' });
      if (method === 'DELETE') {
        accounts.delete(id);
        for (const row of tables.users.filter((user) => user.auth_user_id === id))
          remove('users', row.id);
        return reply(200, {});
      }
      if (method === 'PUT' && body.email) account.email = body.email;
      return reply(200, { ...account, password: undefined });
    }
    if (url.pathname === '/auth/v1/token') {
      const account = [...accounts.values()].find((user) => user.email === body.email);
      if (!account || account.password !== body.password) return reply(400, { message: 'Invalid' });
      return reply(200, {
        access_token: token(account.id, account.email),
        user: { id: account.id },
      });
    }
    if (url.pathname === '/auth/v1/user') {
      // Like the real service, it judges the signature and the expiry, not only the claims.
      const token = String(req.headers.authorization).replace(/^Bearer /, '');
      const [header, payload = '', signature] = token.split('.');
      const expected = createHmac('sha256', FAKE_JWT_SECRET).update(`${header}.${payload}`);
      if (signature !== expected.digest('base64url'))
        return reply(403, { message: 'invalid JWT: signature is invalid' });
      const { sub, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
      if (!(exp > Date.now() / 1000)) return reply(403, { message: 'token is expired' });
      return accounts.has(sub) ? reply(200, { id: sub }) : reply(403, { message: 'No user' });
    }

    const table = url.pathname.slice('/rest/v1/'.length);
    if (!tables[table])
      return reply(404, { code: 'PGRST205', message: 'Could not find the table' });
    if (!server) return reply(401, { code: '42501', message: 'permission denied' });
    if (fault && [table, '*'].includes(fault.table) && fault.methods.includes(method)) {
      hits++;
      if (fault.kind === 'network') return void req.socket.destroy();
      if (fault.kind === 'hang') return;
      if (fault.kind === 'http-500')
        return reply(500, { code: 'XX000', message: 'simulated database failure' });
      answerLost = true;
    }
    if (interruption?.table === table && interruption.method === method) {
      const { action } = interruption;
      interruption = undefined;
      await action();
    }
    const filters = [...url.searchParams]
      .filter(([name]) => !['select', 'order', 'limit', 'on_conflict', 'columns'].includes(name))
      .map(([name, filter]) => [name.split('.'), filter] as [string[], string]);
    const select = (rows: Row[]) =>
      rows
        .map((row) =>
          expand(table, row, parseEmbeds(url.searchParams.get('select') ?? '*'), filters)
        )
        .filter((row): row is Row => row !== null);
    const answer = (status: number, rows: Row[]) => {
      if (!String(req.headers.accept).includes('vnd.pgrst.object')) return reply(status, rows);
      return rows.length === 1
        ? reply(status, rows[0])
        : reply(406, { code: 'PGRST116', message: 'not one row' });
    };
    const wantsRows = String(req.headers.prefer).includes('return=representation');

    if (method === 'GET') {
      if (membershipDelayMs && url.searchParams.has('users.auth_user_id'))
        await new Promise((resolve) => setTimeout(resolve, membershipDelayMs));
      const [column, direction] = (url.searchParams.get('order') ?? '').split('.');
      const rows = select(tables[table]);
      if (column) {
        const sign = direction === 'desc' ? -1 : 1;
        rows.sort((a, b) => sign * String(a[column]).localeCompare(String(b[column])));
      }
      const limit = url.searchParams.get('limit');
      return answer(200, limit === null ? rows : rows.slice(0, Number(limit)));
    }
    if (method === 'POST') {
      const now = new Date().toISOString();
      const unique = url.searchParams.get('on_conflict')?.split(',');
      const added: Row[] = [];
      for (const input of [body].flat()) {
        const problem = violation(table, input);
        if (problem) return reply(problem.code === '23503' ? 409 : 400, problem);
        const taken = (row: Row) =>
          row.id === input.id ||
          UNIQUE[table]?.some((key) => key.every((column) => row[column] === input[column])) ||
          (table === 'agent_operations' &&
            row.run_id === input.run_id &&
            [row, input].every(({ status }) => OPEN.includes(status)));
        if (!unique && tables[table].some(taken))
          return reply(409, { code: '23505', message: 'violates unique constraint' });
        const existing =
          unique && tables[table].find((row) => unique.every((key) => row[key] === input[key]));
        const row = existing ?? storedRow({ id: randomUUID(), created_at: now, updated_at: now });
        Object.assign(row, storedRow(input));
        if (!existing) tables[table].push(row);
        added.push(row);
      }
      return wantsRows ? answer(201, added) : reply(201);
    }
    const affected = tables[table].filter((row) =>
      filters.every(([path, filter]) => matches(row[path[0]], filter))
    );
    if (method === 'PATCH') {
      const problem = violation(table, body);
      if (problem) return reply(400, problem);
      for (const row of affected) Object.assign(row, storedRow(body), { updated_at: nextUpdate() });
    } else {
      for (const row of affected) remove(table, row.id);
    }
    return wantsRows ? answer(200, affected) : reply(204);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    accounts,
    tables,
    requests,
    get hits() {
      return hits;
    },
    fail(table: string, methods: string[], kind: Failure = 'http-500') {
      hits = 0;
      fault = { table, methods, kind };
    },
    recover() {
      fault = undefined;
    },
    /** Lends each project to somebody else, as if every test had its own Alice. Roles stay. */
    ownership: {
      release() {
        for (const project of tables.projects) {
          if (owners.has(project.id)) continue;
          owners.set(project.id, project.owner_id);
          project.owner_id = randomUUID();
        }
      },
      restore() {
        for (const project of tables.projects)
          project.owner_id = owners.get(project.id) ?? project.owner_id;
        owners.clear();
      },
    },
    /** Runs the action once, right before the next such request takes effect. */
    interrupt(table: string, method: string, action: () => Promise<unknown> | void) {
      interruption = { table, method, action };
    },
    delayMembership(ms: number) {
      membershipDelayMs = ms;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
export type FakeSupabase = Awaited<ReturnType<typeof startFakeSupabase>>;
