import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import app from '../src/index.js';
import { RuntimeOfflineError, sendRuntimeRpc } from '../src/services/runtimeBridge.js';
import {
  CHANGE_SET_ID,
  PROJECT_ID,
  RUNTIME_SECRET,
  TASK_ID,
  USER_SECRET,
  WORKSPACE_ID,
  createRoomNamespace,
  installSupabaseStub,
  installWorkerSockets,
  stubEnv,
} from './helpers/supabaseStub.js';

const exp = () => Math.floor(Date.now() / 1000) + 3600;
const userToken = (sub: string) => sign({ sub, exp: exp() }, USER_SECRET, 'HS256');
const runtimeToken = (userId: string) =>
  sign(
    {
      iss: 'co-vibe-worker',
      aud: 'co-vibe-runtime-bridge',
      sub: 'rt-fixture',
      userId,
      role: 'runtime',
      workspaceId: WORKSPACE_ID,
      iat: Math.floor(Date.now() / 1000),
      exp: exp(),
    },
    RUNTIME_SECRET,
    'HS256'
  );
const identity = { runtimeId: 'rt-fixture', publicKey: 'A'.repeat(87) };

type Route = [name: string, method: string, path: string, body: unknown, tables: string[]];
const membership = ['workspaces', 'users', 'project_members'];
const ws = `/api/v1/workspaces/${WORKSPACE_ID}`;
const protectedRoutes: Route[] = [
  ['list projects', 'GET', '/api/v1/projects', undefined, ['users', 'project_members']],
  ['read project', 'GET', `/api/v1/projects/${PROJECT_ID}`, undefined, ['projects', 'users']],
  [
    'list workspaces',
    'GET',
    `/api/v1/projects/${PROJECT_ID}/workspaces`,
    undefined,
    ['projects', ...membership],
  ],
  [
    'create workspace',
    'POST',
    `/api/v1/projects/${PROJECT_ID}/workspaces`,
    { name: 'New' },
    ['projects', 'users', 'project_members'],
  ],
  [
    'join project',
    'POST',
    '/api/v1/projects/join',
    { joinCode: 'JOIN99' },
    ['projects', 'users', 'project_members'],
  ],
  ['git status', 'GET', `${ws}/status`, undefined, membership],
  ['git diff', 'GET', `${ws}/diff`, undefined, membership],
  ['git branch', 'POST', `${ws}/branch`, { branchName: 'next' }, membership],
  ['start pairing', 'POST', `${ws}/runtime/pairing`, identity, membership],
  [
    'list agent tasks',
    'GET',
    `${ws}/agent/tasks`,
    undefined,
    [...membership, 'agent_tasks', 'agent_runs', 'change_sets'],
  ],
  [
    'read agent task',
    'GET',
    `/api/v1/agent/tasks/${TASK_ID}`,
    undefined,
    ['agent_tasks', ...membership, 'agent_runs', 'ai_conversations', 'change_sets'],
  ],
  [
    'accept change set',
    'POST',
    `/api/v1/changesets/${CHANGE_SET_ID}/accept`,
    {},
    ['change_sets', 'agent_tasks', ...membership],
  ],
  [
    'reject change set',
    'POST',
    `/api/v1/changesets/${CHANGE_SET_ID}/reject`,
    {},
    ['change_sets', 'agent_tasks', ...membership],
  ],
];

describe('Infrastructure failures are not access decisions (BUG-027)', () => {
  let db: ReturnType<typeof installSupabaseStub>;
  beforeEach(() => {
    db = installSupabaseStub();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const call = async ([, method, path, body]: Route, user?: string) =>
    app.request(
      path,
      {
        method,
        headers: {
          Origin: 'https://app.test',
          'Content-Type': 'application/json',
          ...(user ? { Authorization: 'Bearer ' + (await userToken(user)) } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      stubEnv()
    );

  it.each(protectedRoutes)('%s returns 503 for each unavailable lookup', async (...route) => {
    // supabase-js retries network failures after 1, 2 and 4 seconds. Keep the retries, drop the wait.
    const schedule = globalThis.setTimeout;
    vi.stubGlobal('setTimeout', (fn: () => void) => schedule(fn, 0));
    for (const table of route[4]) {
      for (const failure of ['http-500', 'network'] as const) {
        db.failing = new Map([[table, failure]]);
        db.writes = [];
        const res = await call(route, 'owner');
        expect([table, failure, res.status]).toEqual([table, failure, 503]);
        const body = (await res.json()) as Record<string, unknown>;
        expect(body.error).toBe('Service Unavailable');
        expect(JSON.stringify(body)).not.toMatch(/fixture outage|fetch failed|supabase/i);
        // Without this header a browser reports a network error instead of the 503.
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.test');
        expect(res.headers.get('Cache-Control')).toContain('no-store');
        expect(db.writes).toEqual([]);
      }
    }
  });

  it('keeps confirmed denials distinct from outages', async () => {
    const [read, branch] = [protectedRoutes[5], protectedRoutes[7]];
    expect((await call(read)).status).toBe(401);
    expect((await call(read, 'outsider')).status).toBe(403);
    expect((await call(branch, 'viewer')).status).toBe(403);
    // An authorized caller reaches the runtime bridge, which reports its own offline state.
    expect(await (await call(read, 'editor')).json()).toMatchObject({
      message: expect.stringContaining('Runtime daemon offline'),
    });
    delete db.roles.editor;
    expect((await call(read, 'editor')).status).toBe(403);
    const missing = `/api/v1/workspaces/99999999-9999-4999-8999-999999999999/status`;
    expect((await call(['', 'GET', missing, undefined, []], 'owner')).status).toBe(404);
  });

  it('reports an outage on room upgrade without contacting the room', async () => {
    const get = vi.fn();
    const connect = async (user = 'owner') =>
      app.request(
        `${ws}/room?token=${await userToken(user)}`,
        { headers: { Upgrade: 'websocket' } },
        stubEnv({ WORKSPACE_ROOM: { idFromName: (id: string) => id, get } as any })
      );
    for (const table of membership) {
      db.failing = new Map([[table, 'http-500']]);
      expect([table, (await connect()).status]).toEqual([table, 503]);
    }
    db.failing.clear();
    for (const auth of [500, 503, 429, 'network'] as const) {
      db.auth = auth;
      expect([auth, (await connect()).status]).toEqual([auth, 503]);
    }
    for (const auth of [401, 403]) {
      db.auth = auth;
      expect([auth, (await connect()).status]).toEqual([auth, 401]);
    }
    db.auth = 'ok';
    expect((await connect('outsider')).status).toBe(403);
    expect(get).not.toHaveBeenCalled();
  });

  it('returns 503 when signing keys cannot be fetched and 401 for a bad signature', async () => {
    const pair = () =>
      crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const [trusted, attacker] = [await pair(), await pair()];
    const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const es256 = async (key: CryptoKey, kid = 'fixture-key') => {
      const input =
        b64({ alg: 'ES256', kid, typ: 'JWT' }) + '.' + b64({ sub: 'owner', exp: exp() });
      const signature = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        new TextEncoder().encode(input)
      );
      return input + '.' + Buffer.from(signature).toString('base64url');
    };
    const database = globalThis.fetch;
    let keys: 'network' | number | 'ok' = 'network';
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!new Request(input, init).url.endsWith('/jwks.json')) return database(input, init);
      if (keys === 'network') throw new TypeError('fetch failed');
      if (keys !== 'ok') return new Response('unavailable', { status: keys });
      const jwk = await crypto.subtle.exportKey('jwk', trusted.publicKey);
      return Response.json({ keys: [{ ...jwk, kid: 'fixture-key' }] });
    });
    const me = async (token: string) =>
      (
        await app.request(
          '/api/v1/auth/me',
          { headers: { Authorization: 'Bearer ' + token } },
          stubEnv()
        )
      ).status;
    const valid = await es256(trusted.privateKey);
    expect(await me(valid)).toBe(503);
    keys = 500;
    expect(await me(valid)).toBe(503);
    keys = 'ok';
    expect(await me(valid)).toBe(200);
    expect(await me(await es256(attacker.privateKey))).toBe(401);
    expect(await me(await es256(trusted.privateKey, 'unknown-key'))).toBe(401);
  });

  describe('runtime grants', () => {
    const validate = async (user = 'editor') =>
      (
        await app.request(
          '/api/v1/runtime/pairing/validate',
          {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + (await runtimeToken(user)),
              'X-CoVibe-Runtime-Protocol': '2',
            },
          },
          stubEnv()
        )
      ).status;

    it('keeps a grant through an outage and revokes it once removal is confirmed', async () => {
      expect(await validate()).toBe(204);
      for (const table of membership) {
        db.failing = new Map([[table, 'http-500']]);
        expect([table, await validate()]).toEqual([table, 503]);
        expect(
          (await app.request('/ws/runtime?token=' + (await runtimeToken('editor')), {}, stubEnv()))
            .status
        ).toBe(503);
      }
      db.failing.clear();
      expect(await validate()).toBe(204);
      expect(await validate('viewer')).toBe(403);
      delete db.roles.editor;
      expect(await validate()).toBe(403);
    });

    it('closes the heartbeat socket for retry in an outage and permanently on revocation', async () => {
      const sockets = installWorkerSockets();
      const env = stubEnv();
      env.WORKSPACE_ROOM = createRoomNamespace(() => env).binding;
      const expectOffline = () =>
        expect(sendRuntimeRpc(env, WORKSPACE_ID, 'editor', 'git.status')).rejects.toBeInstanceOf(
          RuntimeOfflineError
        );
      const connect = async () => {
        const res = await app.request(
          '/ws/runtime?token=' + (await runtimeToken('editor')),
          { headers: { Upgrade: 'websocket' } },
          env
        );
        expect(res.status).toBe(101);
        return sockets[sockets.length - 1];
      };
      const ping = { data: JSON.stringify({ type: 'ping', id: '1' }) };

      const first = await connect();
      db.failing.set('project_members', 'http-500');
      await first.emit('message', ping);
      expect(first.closed?.code).toBe(1013);
      expect(first.sent).toEqual([]);
      await expectOffline();

      db.failing.clear();
      const second = await connect();
      await second.emit('message', ping);
      expect(JSON.parse(second.sent[0])).toMatchObject({ type: 'pong' });
      delete db.roles.editor;
      await second.emit('message', ping);
      expect(second.closed?.code).toBe(1008);
      await expectOffline();
    });
  });
});
