import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNTIME_STALE_AFTER_MS } from '../src/durable-objects/RuntimeConnection.js';
import type { Env } from '../src/middleware/auth.js';
import { inMemoryProjectService } from '../src/services/projectService.js';
import { connectRuntime, sendRuntimeRpc } from '../src/services/runtimeBridge.js';
import { createRuntimeNamespace } from './helpers/runtimeNamespace.js';

const WORKSPACE = 'abcdef01-1111-4111-8111-abcdefabcdef';
const OTHER_WORKSPACE = 'abcdef02-1111-4111-8111-abcdefabcdef';
const alice = { workspaceId: WORKSPACE, userId: 'alice' };
const bob = { workspaceId: WORKSPACE, userId: 'bob' };

/** Unit tests. The object's code is real. Its sockets, storage and clock are fakes. */
describe('RuntimeConnection (ADR-016)', () => {
  let runtimes: ReturnType<typeof createRuntimeNamespace>;
  const membership = () => vi.mocked(inMemoryProjectService.checkWorkspaceMembership);
  beforeEach(() => {
    runtimes = createRuntimeNamespace();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(inMemoryProjectService, 'checkWorkspaceMembership').mockImplementation(
      async (workspaceId) => ({ status: 'ok', role: 'owner', projectId: 'project', workspaceId })
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const send = (
    { workspaceId, userId }: typeof alice,
    method: Parameters<typeof sendRuntimeRpc>[3] = 'git.status',
    params = {},
    timeoutMs = 5_000
  ) => sendRuntimeRpc(runtimes.env, workspaceId, userId, method, params, timeoutMs);
  const offline = { code: 'RUNTIME_OFFLINE', status: 503 };
  const unknown = { code: 'RUNTIME_OUTCOME_UNKNOWN', status: 504 };

  it('sends a request in the shared format and returns the result', async () => {
    const runtime = await runtimes.connect(alice, () => ({ staged: ['a.ts'] }));
    expect(runtime.response.status).toBe(101);
    await expect(send(alice)).resolves.toEqual({ staged: ['a.ts'] });
    expect(runtime.received).toEqual([
      {
        type: 'rpc.request',
        requestId: expect.any(String),
        method: 'git.status',
        workspaceId: WORKSPACE,
        params: {},
      },
    ]);
  });

  it('accepts binary answers and ignores invalid ones', async () => {
    const runtime = await runtimes.connect(alice);
    const pending = send(alice);
    await vi.waitFor(() => expect(runtime.received).toHaveLength(1));
    const { requestId } = runtime.received[0];
    for (const data of ['not-json{', 'null', '{"type":"rpc.response"}', '{"type":"other"}'])
      await runtime.socket.emit('message', { data });
    const answer = { type: 'rpc.response', requestId, ok: true, result: 'ready' };
    await runtime.socket.emit('message', {
      data: new TextEncoder().encode(JSON.stringify(answer)).buffer,
    });
    await expect(pending).resolves.toBe('ready');
  });

  it('matches concurrent answers to their requests in any order, and each only once', async () => {
    const runtime = await runtimes.connect(alice);
    const messages = Array.from({ length: 20 }, (_, index) => `commit ${index}`);
    const pending = messages.map((message) => send(alice, 'git.commit', { message }));
    await vi.waitFor(() => expect(runtime.received).toHaveLength(20));
    expect(new Set(runtime.received.map(({ requestId }) => requestId)).size).toBe(20);
    for (const { requestId, params } of [...runtime.received].reverse()) {
      await runtime.answer(requestId, params.message);
      await runtime.answer(requestId, 'a second answer');
    }
    await expect(Promise.all(pending)).resolves.toEqual(messages);
  });

  it('gives each user and workspace a separate object', async () => {
    const own = await runtimes.connect(alice, () => 'alice');
    const theirs = await runtimes.connect(bob, () => 'bob');
    await expect(Promise.all([send(alice), send(bob)])).resolves.toEqual(['alice', 'bob']);
    await expect(send({ ...alice, workspaceId: OTHER_WORKSPACE })).rejects.toMatchObject(offline);
    await expect(send({ ...alice, userId: 'mallory' })).rejects.toMatchObject(offline);
    expect(own.received).toHaveLength(1);
    expect(theirs.received).toHaveLength(1);
    expect([...runtimes.rooms.keys()]).toContain(`runtime:${WORKSPACE}:alice`);

    // A runtime cannot answer a request that another runtime received.
    const pending = send(alice, 'git.diff');
    const settled = expect(pending).resolves.toBe('alice');
    await theirs.answer(own.received[1]?.requestId ?? 'unknown', 'forged');
    await settled;
  });

  it('refuses a connection or request for another identity, even inside one object', async () => {
    const object = (runtimes.env as Required<Env['Bindings']>).WORKSPACE_ROOM;
    const env = {
      WORKSPACE_ROOM: { ...object, idFromName: () => 'one-object', get: object.get },
    } as unknown as Env['Bindings'];
    const grant = (userId: string) => {
      const iat = Math.floor(Date.now() / 1000);
      return {
        iss: 'co-vibe-worker',
        aud: 'co-vibe-runtime-bridge',
        sub: 'rt',
        userId,
        role: 'runtime',
        workspaceId: WORKSPACE,
        iat,
        exp: iat + 60,
      } as const;
    };
    expect((await connectRuntime(env, grant('alice'))).status).toBe(101);
    expect((await connectRuntime(env, grant('bob'))).status).toBe(403);
    await expect(sendRuntimeRpc(env, WORKSPACE, 'bob', 'git.status')).rejects.toMatchObject(
      offline
    );
  });

  it('replaces a reconnecting runtime without mixing the two connections', async () => {
    const first = await runtimes.connect(alice);
    const pending = expect(send(alice, 'git.commit')).rejects.toMatchObject(unknown);
    await vi.waitFor(() => expect(first.received).toHaveLength(1));
    const second = await runtimes.connect(alice);
    await pending;
    expect(first.socket.closed?.code).toBe(1008);
    // Late events of the old connection change nothing.
    await first.answer(first.received[0].requestId, 'late');
    await first.disconnect();
    const next = send(alice);
    await vi.waitFor(() => expect(second.received).toHaveLength(1));
    await first.answer(second.received[0].requestId, 'forged');
    await second.answer(second.received[0].requestId, 'second');
    await expect(next).resolves.toBe('second');
    expect(second.socket.closed).toBeUndefined();
  });

  it('does not let an older pairing take over from a newer one', async () => {
    const now = Math.floor(Date.now() / 1000);
    const newer = await runtimes.connect({ ...alice, runtimeId: 'new', iat: now }, () => 'new');
    const older = await runtimes.connect(
      { ...alice, runtimeId: 'old', iat: now - 60 },
      () => 'old'
    );
    expect(older.socket.closed).toEqual({ code: 1008, reason: 'Runtime connection replaced' });
    expect(newer.socket.closed).toBeUndefined();
    await expect(send(alice)).resolves.toBe('new');
    // Once the newer runtime is gone, the older one may be used again.
    await newer.disconnect();
    await runtimes.connect({ ...alice, runtimeId: 'old', iat: now - 60 }, () => 'old');
    await expect(send(alice)).resolves.toBe('old');
  });

  it('says that a change may have run when the connection is lost during it', async () => {
    const runtime = await runtimes.connect(alice);
    const commit = expect(send(alice, 'git.commit')).rejects.toMatchObject(unknown);
    const status = expect(send(alice)).rejects.toMatchObject({
      code: 'RUNTIME_DISCONNECTED',
      status: 503,
    });
    await vi.waitFor(() => expect(runtime.received).toHaveLength(2));
    await runtime.disconnect(1006);
    await commit;
    await status;
    await expect(send(alice)).rejects.toMatchObject(offline);
  });

  it('reports a timeout and ignores the late answer', async () => {
    const runtime = await runtimes.connect(alice);
    await expect(send(alice, 'git.commit', {}, 30)).rejects.toMatchObject({
      code: 'RUNTIME_TIMEOUT',
      status: 504,
      message: expect.stringContaining('may still have finished'),
    });
    await runtime.answer(runtime.received[0].requestId, 'late');
    const next = send(alice);
    await vi.waitFor(() => expect(runtime.received).toHaveLength(2));
    await runtime.answer(runtime.received[1].requestId, 'in time');
    await expect(next).resolves.toBe('in time');
  });

  it('treats a silent or expired connection as gone and closes it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const silent = await runtimes.connect(alice, () => 'silent');
    vi.setSystemTime(Date.now() + RUNTIME_STALE_AFTER_MS - 1_000);
    await expect(send(alice)).resolves.toBe('silent');
    // The answer above counted as a sign of life. A heartbeat does too.
    vi.setSystemTime(Date.now() + RUNTIME_STALE_AFTER_MS - 1_000);
    await silent.ping();
    vi.setSystemTime(Date.now() + RUNTIME_STALE_AFTER_MS + 1_000);
    await expect(send(alice)).rejects.toMatchObject(offline);
    expect(silent.socket.closed?.code).toBe(1013);

    const iat = Math.floor(Date.now() / 1000);
    const expiring = await runtimes.connect({ ...bob, iat, exp: iat + 30 }, () => 'expiring');
    await expect(send(bob)).resolves.toBe('expiring');
    vi.setSystemTime(Date.now() + 30_000);
    await expiring.ping();
    expect(expiring.socket.closed?.code).toBe(1008);
    await expect(send(bob)).rejects.toMatchObject(offline);
  });

  it('checks membership at every heartbeat', async () => {
    const runtime = await runtimes.connect(alice, () => 'ok');
    await runtime.ping('p-1');
    expect(JSON.parse(runtime.socket.sent[0])).toMatchObject({ type: 'pong', replyTo: 'p-1' });
    membership().mockResolvedValue({ status: 'forbidden' });
    await runtime.ping();
    expect(runtime.socket.closed).toEqual({ code: 1008, reason: 'Runtime access revoked' });
    await expect(send(alice)).rejects.toMatchObject(offline);

    membership().mockRejectedValue(new Error('database unavailable'));
    const retry = await runtimes.connect(alice, () => 'ok');
    await retry.ping();
    expect(retry.socket.closed?.code).toBe(1013);
  });

  it('continues after the object was removed from memory', async () => {
    const runtime = await runtimes.connect(alice, () => 'awake');
    runtimes.rooms.get(`runtime:${WORKSPACE}:alice`)!.wake();
    await expect(send(alice)).resolves.toBe('awake');
    expect(runtime.socket.closed).toBeUndefined();
    await runtime.disconnect();
    expect([...runtimes.rooms.get(`runtime:${WORKSPACE}:alice`)!.storage.keys()]).toEqual([]);
  });

  it('reports a request that could not be sent as offline', async () => {
    const runtime = await runtimes.connect(alice);
    runtime.socket.onSend = () => {
      throw new Error('socket broken');
    };
    await expect(send(alice, 'git.commit')).rejects.toMatchObject(offline);
    expect(runtime.socket.closed?.code).toBe(1013);
  });

  it('never repeats a request when the object fails, and does not call it offline', async () => {
    const calls: string[] = [];
    const owner = (fetch: (request: Request) => Promise<Response>) =>
      ({
        WORKSPACE_ROOM: {
          idFromName: (name: string) => name,
          get: () => ({
            fetch: (request: Request) => {
              calls.push(request.url);
              return fetch(request);
            },
          }),
        },
      }) as unknown as Env['Bindings'];
    const commit = (env?: Env['Bindings']) => sendRuntimeRpc(env, WORKSPACE, 'alice', 'git.commit');
    const failing = owner(async () => {
      throw new Error('Durable Object reset');
    });
    await expect(commit(failing)).rejects.toMatchObject(unknown);
    await expect(
      commit(owner(async () => new Response('', { status: 500 })))
    ).rejects.toMatchObject(unknown);
    expect(calls).toHaveLength(2);
    // Nothing was sent if the binding is missing.
    await expect(commit(undefined)).rejects.toMatchObject(offline);
    await expect(commit({})).rejects.toMatchObject(offline);
  });
});
