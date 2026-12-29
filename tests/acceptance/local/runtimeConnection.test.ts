import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { createFixture, pause, until, type Fixture, type Identity } from '../fixture.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';
import { connect, pairScriptedRuntime, type RuntimeSocket } from './scriptedRuntime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/**
 * Integration: the real Worker and Durable Objects in the local Workers engine, over real HTTP
 * and WebSockets. The engine enforces the rule that broke TASK-061. The runtime is scripted, so
 * a test can choose when it fails. `runtimeBridge.test.ts` uses the real runtime process.
 */
describe('SIMULATED: runtime connections across Worker requests (TASK-061)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  beforeAll(async () => {
    worker = await startLocalWorker({ secondInstance: true });
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
    bob = await fixture.identity('Bob');
  });
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  /** Each test has its own project, so tests can run at the same time. */
  async function setup() {
    const project = await fixture.project(alice, 'bridge');
    const workspaceId = await fixture.workspace(alice, project.id);
    await fixture.join(bob, project.joinCode);
    await fixture.setRole(bob, project.id, 'editor');
    const route = `/api/v1/workspaces/${workspaceId}`;
    const read = async (response: Response): Promise<Record<string, any>> => ({
      ...((await response.json()) as object),
      http: response.status,
    });
    return {
      project,
      workspaceId,
      pair: (actor = alice) => pairScriptedRuntime(fixture, actor, workspaceId),
      status: async (actor = alice) => read(await fixture.request(actor, `${route}/status`)),
      commit: async (message = 'Release commit', actor = alice) =>
        read(await fixture.post(actor, `${route}/commit`, { message })),
      clone: async (repoUrl: string) =>
        read(await fixture.post(alice, `${route}/clone`, { repoUrl })),
      statusFromSecondInstance: async () =>
        read(
          await worker.second(`${route}/status`, {
            headers: { Authorization: `Bearer ${alice.token}` },
          })
        ),
      object: (actor: Identity, path: string) =>
        worker.object(`runtime:${workspaceId}:${actor.id}`, path),
    };
  }
  /** Answers the next request, and returns what the Worker told its caller. */
  async function answered(
    runtime: RuntimeSocket,
    request: () => Promise<Record<string, any>>,
    result: unknown = { branch: 'main' }
  ) {
    const count = runtime.received.length + 1;
    const response = request();
    await runtime.requests(count);
    runtime.answer(runtime.received[count - 1].requestId, result);
    return response;
  }
  const OFFLINE = { http: 503, code: 'RUNTIME_OFFLINE' };
  const UNKNOWN = { http: 504, code: 'RUNTIME_OUTCOME_UNKNOWN' };

  it.concurrent(
    'answers later requests, also from a Worker instance that never saw the runtime',
    async ({ expect }) => {
      const { pair, status, statusFromSecondInstance } = await setup();
      const runtime = await (await pair()).connect();
      expect(runtime.status).toBe(101);
      for (const branch of ['first', 'second', 'third'])
        expect(await answered(runtime, status, { branch })).toEqual({
          http: 200,
          status: { branch },
        });
      const elsewhere = await answered(runtime, statusFromSecondInstance, { branch: 'elsewhere' });
      expect(elsewhere).toEqual({ http: 200, status: { branch: 'elsewhere' } });
    }
  );

  it.concurrent('does not mix twenty concurrent answers in reverse order', async ({ expect }) => {
    const { pair, clone } = await setup();
    const runtime = await (await pair()).connect();
    const names = Array.from({ length: 20 }, (_, index) => `repository-${index}`);
    const responses = Promise.all(names.map((name) => clone(`https://github.com/example/${name}`)));
    await runtime.requests(20);
    for (const { requestId, params } of [...runtime.received].reverse())
      runtime.answer(requestId, { branch: params.repoUrl.split('/').pop() });
    expect((await responses).map(({ http, branch }) => [http, branch])).toEqual(
      names.map((name) => [200, name])
    );
  });

  it.concurrent(
    'says that a change may have run when the connection is lost during it',
    async ({ expect }) => {
      const { pair, status, commit } = await setup();
      const pairing = await pair();
      const runtime = await pairing.connect();
      const responses = Promise.all([commit(), status()]);
      await runtime.requests(2);
      runtime.drop();
      const [change, read] = await responses;
      expect(change).toMatchObject(UNKNOWN);
      expect(read).toMatchObject({ http: 503, code: 'RUNTIME_DISCONNECTED' });
      expect(await status()).toMatchObject(OFFLINE);

      // The same pairing connects again. The interrupted commit is not sent a second time.
      const again = await pairing.connect();
      expect(await answered(again, status)).toMatchObject({ http: 200 });
      expect(again.received.map(({ method }) => method)).toEqual(['git.status']);
    }
  );

  it.concurrent('reports a missing answer after the time limit', async ({ expect }) => {
    const { pair, status, commit } = await setup();
    const runtime = await (await pair()).connect();
    const startedAt = Date.now();
    expect(await commit()).toMatchObject({ http: 504, code: 'RUNTIME_TIMEOUT' });
    expect(Date.now() - startedAt).toBeGreaterThan(14_000);
    expect(Date.now() - startedAt).toBeLessThan(19_000);
    runtime.answer(runtime.received[0].requestId, 'late');
    expect(await answered(runtime, status, { branch: 'after' })).toMatchObject({
      status: { branch: 'after' },
    });
  });

  it.concurrent(
    'keeps one connection when a runtime connects several times',
    async ({ expect }) => {
      const { pair, status } = await setup();
      const pairing = await pair();
      const sockets = await Promise.all([pairing.connect(), pairing.connect(), pairing.connect()]);
      await until('the extra connections to close', () => {
        return sockets.filter(({ closed }) => closed).length === 2;
      });
      const [active] = sockets.filter(({ closed }) => !closed);
      expect(sockets.filter(({ closed }) => closed?.code === 1008)).toHaveLength(2);
      expect(await answered(active, status)).toMatchObject({ http: 200 });
      expect(sockets.map(({ received }) => received.length).sort()).toEqual([0, 0, 1]);
    }
  );

  it.concurrent('does not let an older pairing displace a newer one', async ({ expect }) => {
    const { pair, status } = await setup();
    const older = await pair();
    await pause(1_100); // Grants are issued with a precision of one second.
    const newer = await (await pair()).connect();
    const refused = await older.connect();
    await until('the older runtime to be refused', () => refused.closed);
    expect(refused.closed).toEqual({ code: 1008, reason: 'Runtime connection replaced' });
    expect(await answered(newer, status)).toMatchObject({ http: 200 });
    expect(newer.closed).toBeUndefined();
  });

  it.concurrent('refuses every credential except a valid runtime grant', async ({ expect }) => {
    const { pair, status } = await setup();
    const { token } = await pair();
    const [header, claims, signature] = token.split('.');
    const forgedClaims = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(claims, 'base64url').toString()), userId: bob.id })
    ).toString('base64url');
    for (const credential of [
      undefined,
      'not-a-token',
      alice.token,
      [header, forgedClaims, signature].join('.'),
      [Buffer.from('{"alg":"none"}').toString('base64url'), claims, ''].join('.'),
    ])
      expect((await connect(fixture.api, credential)).status).toBe(401);
    expect(await status()).toMatchObject(OFFLINE);
    expect(await status(bob)).toMatchObject(OFFLINE);
  });

  it.concurrent('never crosses users or workspaces', async ({ expect }) => {
    const [one, two] = await Promise.all([setup(), setup()]);
    const runtime = await (await one.pair()).connect();
    // The same user in another workspace, and another member in the same workspace.
    expect(await two.status()).toMatchObject(OFFLINE);
    expect(await one.commit('Not mine', bob)).toMatchObject(OFFLINE);
    expect(runtime.received).toEqual([]);

    // Bob's runtime cannot answer a request that Alice's runtime received.
    const other = await (await one.pair(bob)).connect();
    const response = one.status();
    await runtime.requests(1);
    other.answer(runtime.received[0].requestId, { branch: 'forged' });
    await pause(300);
    runtime.answer(runtime.received[0].requestId, { branch: 'genuine' });
    expect(await response).toEqual({ http: 200, status: { branch: 'genuine' } });

    // A removed member reaches nothing, and the next heartbeat ends the connection for good.
    await fixture.removeMember(bob, one.project.id);
    expect((await one.status(bob)).http).toBe(403);
    other.ping();
    await until('the removed member to be disconnected', () => other.closed);
    expect(other.closed).toEqual({ code: 1008, reason: 'Runtime access revoked' });
    expect(await answered(runtime, one.status)).toMatchObject({ http: 200 });
  });

  it.concurrent('recovers when the object that owns the connection fails', async ({ expect }) => {
    const { pair, status, commit, object } = await setup();
    const pairing = await pair();
    const runtime = await pairing.connect();
    const response = commit();
    await runtime.requests(1);
    await object(alice, '/crash').catch(() => {});
    expect(await response).toMatchObject(UNKNOWN);
    await until('the runtime to notice', () => runtime.closed);
    expect(await status()).toMatchObject(OFFLINE);
    expect(runtime.received).toHaveLength(1);

    const again = await pairing.connect();
    expect(await answered(again, status)).toMatchObject({ http: 200 });
  });

  it.concurrent('keeps the connection while its object hibernates', async ({ expect }) => {
    const { pair, status, object } = await setup();
    const runtime = await (await pair()).connect();
    expect(await answered(runtime, status)).toMatchObject({ http: 200 });
    // Hibernation follows after about ten seconds without any event.
    await pause(13_000);
    const response = answered(runtime, status, { branch: 'after hibernation' });
    expect(await response).toMatchObject({ status: { branch: 'after hibernation' } });
    expect(runtime.closed).toBeUndefined();
    expect(await (await object(alice, '/starts')).json()).toMatchObject({ starts: 2 });
  });
});
