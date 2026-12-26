import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, type Fixture, type Identity } from '../fixture.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 45_000, hookTimeout: 45_000 });

const WEBSITE = 'https://app.test';
type Answer = Record<string, any> & { http: number };

/**
 * Simulated: the real Worker in the local engine, with a fake Supabase. Each status goes the way
 * the website sends it: the browser first asks whether it may, and sends nothing if it may not.
 */
describe('SIMULATED: the website saves the status of a task (BUG-037)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  let mallory: Identity;
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
    bob = await fixture.identity('Bob');
    mallory = await fixture.identity('Mallory');
  });
  afterEach(() => worker.supabase.recover());
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  /** A request from the website, with the rules that a browser applies to it. */
  async function fromBrowser(
    path: string,
    { method = 'POST', body = {} as unknown, actor = alice, origin = WEBSITE } = {}
  ): Promise<Answer> {
    const permission = await fetch(worker.target.api + path, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });
    const list = (name: string) =>
      (permission.headers.get(`Access-Control-Allow-${name}`) ?? '').toLowerCase().split(',');
    if (
      permission.headers.get('Access-Control-Allow-Origin') !== origin ||
      !list('Methods').includes(method.toLowerCase()) ||
      !['authorization', 'content-type'].every((name) => list('Headers').includes(name))
    )
      throw new TypeError('Failed to fetch');
    const response = await fetch(worker.target.api + path, {
      method,
      headers: {
        Origin: origin,
        Authorization: `Bearer ${actor.token}`,
        'Content-Type': 'application/json',
      },
      ...(method === 'GET' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    return { ...((await response.json()) as object), http: response.status };
  }

  async function setup() {
    const project = await fixture.project(alice, 'status');
    const workspaceId = await fixture.workspace(alice, project.id);
    await fixture.join(bob, project.joinCode);
    await fixture.setRole(bob, project.id, 'editor');
    const [taskId, runId] = [randomUUID(), randomUUID()];
    const created = await fromBrowser(`/api/v1/workspaces/${workspaceId}/agent/tasks`, {
      body: { prompt: 'Fix the login', taskId, runId },
    });
    expect(created.http).toBe(201);
    const task = `/api/v1/agent/tasks/${taskId}`;
    const row = async (table: string, id: string) => (await fixture.rows(table, { id }))[0];
    return {
      projectId: project.id,
      taskId,
      runId,
      task,
      report: (body: unknown, actor = alice) =>
        fromBrowser(`${task}/status`, { method: 'PATCH', body, actor }),
      progress: (state: string, actor = alice) =>
        fromBrowser(`${task}/runs/${runId}/progress`, {
          body: { state, stepName: 'Step', message: `Now ${state}` },
          actor,
        }),
      say: (content: string, run: string, actor = alice) =>
        fromBrowser(`${task}/conversations`, {
          body: { id: randomUUID(), runId: run, role: 'user', content },
          actor,
        }),
      /** What a person sees after reloading the page. */
      seen: async (actor = alice) => (await fromBrowser(task, { method: 'GET', actor })).task,
      status: async () => (await row('agent_tasks', taskId)).status,
      run: (id = runId) => row('agent_runs', id),
      results: async () =>
        (await fixture.rows('ai_conversations', { task_id: taskId, role: 'assistant' })).length,
    };
  }

  it('saves what the website reports, and a reload shows it', async () => {
    const chat = await setup();
    await chat.progress('EXECUTING');
    expect(await chat.report({ status: 'interrupted', runId: chat.runId })).toEqual({
      http: 200,
      ok: true,
    });
    expect(await chat.seen()).toMatchObject({ status: 'interrupted' });
    // A lost connection is not a result, so the run is still open.
    expect((await chat.run()).completed_at).toBeFalsy();

    expect(
      await chat.report({ status: 'failed', runId: chat.runId, error: 'The runtime refused it.' })
    ).toMatchObject({ http: 200 });
    expect(await chat.seen()).toMatchObject({
      status: 'failed',
      runs: [{ status: 'failed', errorMessage: 'The runtime refused it.' }],
    });
  });

  it('lets no other website ask', async () => {
    const chat = await setup();
    await expect(
      fromBrowser(`${chat.task}/status`, {
        method: 'PATCH',
        body: { status: 'failed' },
        origin: 'https://evil.test',
      })
    ).rejects.toThrow('Failed to fetch');
    expect(await chat.status()).toBe('planning');
  });

  it('keeps a result over every later report', async () => {
    const chat = await setup();
    await chat.progress('EXECUTING');
    await chat.progress('SUCCESS');
    expect(await chat.status()).toBe('completed');
    for (const status of ['planning', 'executing', 'interrupted', 'failed', 'awaiting_review'])
      expect(await chat.report({ status, runId: chat.runId })).toMatchObject({
        http: 409,
        code: 'STATUS_NOT_APPLIED',
      });
    // The same result again is the same request again.
    for (let i = 0; i < 2; i++)
      expect(await chat.report({ status: 'completed', runId: chat.runId })).toMatchObject({
        http: 200,
      });
    expect(await chat.status()).toBe('completed');
    expect(await chat.results()).toBe(1);
  });

  it('does not let a report about an older run change a newer one', async () => {
    const chat = await setup();
    const next = randomUUID();
    expect((await chat.say('And the logout', next)).http).toBe(201);
    expect(await chat.report({ status: 'failed', runId: chat.runId })).toMatchObject({ http: 409 });
    expect(await chat.status()).toBe('planning');
    expect((await chat.run(next)).completed_at).toBeFalsy();
  });

  it.each([
    ['an unknown status', { status: 'done' }],
    ['a cancellation that no runtime confirmed', { status: 'cancelled' }],
    ['no status', { runId: randomUUID() }],
    ['a wrong type', { status: 7 }],
    ['a run ID that is none', { status: 'failed', runId: 'all' }],
    ['a list', []],
    ['no JSON', '{"status":'],
  ])('refuses %s', async (_name, body) => {
    const chat = await setup();
    expect(await chat.report(body)).toMatchObject({ http: 400 });
    expect(await chat.status()).toBe('planning');
    expect((await chat.run()).completed_at).toBeFalsy();
  });

  it('refuses a run of another task', async () => {
    const [one, two] = [await setup(), await setup()];
    expect(await one.report({ status: 'failed', runId: two.runId })).toMatchObject({ http: 409 });
    expect([await one.status(), await two.status()]).toEqual(['planning', 'planning']);
  });

  describe('who may report', () => {
    it('refuses strangers, viewers and an expired session', async () => {
      const chat = await setup();
      const body = { status: 'failed', runId: chat.runId };
      expect((await chat.report(body, mallory)).http).toBe(403);
      await fixture.setRole(bob, chat.projectId, 'viewer');
      expect((await chat.report(body, bob)).http).toBe(403);
      expect((await chat.report(body, { ...alice, token: 'expired' })).http).toBe(401);
      expect(await chat.status()).toBe('planning');
    });

    it('lets another editor read a run, and not report about it', async () => {
      const chat = await setup();
      await chat.progress('EXECUTING');
      const refused = { http: 403, code: 'NOT_YOUR_RUN' };
      const id = randomUUID();
      const diffData = { changeSetId: id, filePath: 'a.ts', modifiedContent: 'planted' };
      const base = `${chat.task}/runs/${chat.runId}`;
      const attempts: Array<[string, unknown]> = [
        [`${base}/progress`, { state: 'SUCCESS', message: 'Forged' }],
        [`${base}/progress`, { state: 'AWAITING_APPROVAL', diffData }],
        [`${base}/changeset`, { changeSetId: id, diffData }],
        [`${chat.task}/progress`, { runId: chat.runId, event: { state: 'FAILED' } }],
        [`${chat.task}/changesets`, { runId: chat.runId, patch: 'planted', changeSetId: id }],
        // The result of a run is saved under the ID of the run.
        [`${chat.task}/conversations`, { id: chat.runId, role: 'assistant', content: 'Forged' }],
        [
          `${chat.task}/conversations`,
          { id: randomUUID(), runId: chat.runId, role: 'user', content: 'Forged' },
        ],
      ];
      for (const [path, body] of attempts)
        expect(await fromBrowser(path, { body, actor: bob })).toMatchObject(refused);
      // Also without naming the run, or in capital letters.
      expect(await chat.report({ status: 'failed' }, bob)).toMatchObject(refused);
      expect(
        await chat.report({ status: 'failed', runId: chat.runId.toUpperCase() }, bob)
      ).toMatchObject(refused);

      expect(await chat.seen(bob)).toMatchObject({
        status: 'executing',
        changeSets: [],
        runs: [{ status: 'running', startedByYou: false }],
      });
      expect(await chat.results()).toBe(0);
      await chat.progress('SUCCESS');
      expect(await chat.status()).toBe('completed');
      expect(await chat.results()).toBe(1);
    });

    it('ends no unfinished run of another person, and says why', async () => {
      const chat = await setup();
      await chat.progress('EXECUTING');
      const bobs = randomUUID();
      expect(await chat.say('My turn', bobs, bob)).toMatchObject({
        http: 409,
        code: 'RUN_IN_PROGRESS',
      });
      // Nothing of the refused message was saved.
      expect(await chat.run(bobs)).toBeUndefined();
      expect((await chat.seen()).conversations).toHaveLength(1);
      expect((await chat.run()).completed_at).toBeFalsy();

      await chat.progress('SUCCESS');
      expect((await chat.say('My turn', bobs, bob)).http).toBe(201);
      expect(await chat.report({ status: 'failed', runId: bobs }, alice)).toMatchObject({
        http: 403,
      });
      expect(await chat.report({ status: 'failed', runId: bobs }, bob)).toMatchObject({
        http: 200,
      });
    });

    it('still lets an editor complete a run from before runs named a person', async () => {
      const chat = await setup();
      worker.supabase.tables.agent_runs.find(({ id }) => id === chat.runId)!.started_by = null;
      expect(await chat.report({ status: 'failed', runId: chat.runId }, bob)).toMatchObject({
        http: 200,
      });
    });
  });

  describe('repeats and simultaneous reports', () => {
    it('gives twenty identical reports one effect', async () => {
      const chat = await setup();
      const answers = await Promise.all(
        Array.from({ length: 20 }, () => chat.report({ status: 'failed', runId: chat.runId }))
      );
      expect(new Set(answers.map(({ http }) => http))).toEqual(new Set([200]));
      expect(await chat.status()).toBe('failed');
    });

    it('keeps one of two different results, and the task agrees with its run', async () => {
      for (let round = 0; round < 5; round++) {
        const chat = await setup();
        const answers = await Promise.all([
          chat.report({ status: 'failed', runId: chat.runId }),
          chat.report({ status: 'completed', runId: chat.runId }),
          chat.report({ status: 'interrupted', runId: chat.runId }),
        ]);
        expect(
          answers
            .slice(0, 2)
            .map(({ http }) => http)
            .sort()
        ).toEqual([200, 409]);
        const status = answers[0].http === 200 ? 'failed' : 'completed';
        expect(await chat.status()).toBe(status);
        expect((await chat.run()).status).toBe(status);
      }
    });
  });

  describe('a database that fails', () => {
    it.each(['http-500', 'network'] as const)(
      'says that nothing was saved, and saves the repeated report (%s)',
      async (kind) => {
        const chat = await setup();
        const body = { status: 'interrupted', runId: chat.runId };
        worker.supabase.fail('agent_tasks', ['PATCH'], kind);
        const answer = await chat.report(body);
        expect(answer.http).toBeGreaterThanOrEqual(500);
        expect(answer.ok).toBeUndefined();
        expect(JSON.stringify(answer)).not.toContain('simulated');
        worker.supabase.recover();
        expect(await chat.status()).toBe('planning');
        expect((await chat.report(body)).http).toBe(200);
        expect(await chat.status()).toBe('interrupted');
      }
    );

    it('calls a saved report unconfirmed if the answer was lost, and a repeat confirms it', async () => {
      const chat = await setup();
      const body = { status: 'failed', runId: chat.runId, error: 'First reason' };
      worker.supabase.fail('agent_runs', ['PATCH'], 'answer-lost');
      expect(await chat.report(body)).toMatchObject({ http: 504, code: 'WRITE_UNKNOWN' });
      worker.supabase.recover();
      const ended = await chat.run();
      expect(ended).toMatchObject({ status: 'failed', error_message: 'First reason' });
      expect(await chat.status()).toBe('planning');

      expect((await chat.report(body)).http).toBe(200);
      expect(await chat.status()).toBe('failed');
      expect(await chat.run()).toEqual(ended);
    });

    it('changes nothing if it cannot tell who started the run', async () => {
      const chat = await setup();
      worker.supabase.fail('agent_tasks', ['GET']);
      expect((await chat.report({ status: 'failed', runId: chat.runId })).http).toBe(503);
      worker.supabase.recover();
      expect(await chat.status()).toBe('planning');
      expect((await chat.run()).completed_at).toBeFalsy();
    });

    it('still has the last saved status after the Worker restarts', async () => {
      const chat = await setup();
      await chat.report({ status: 'interrupted', runId: chat.runId });
      await worker.restart();
      expect(await chat.seen()).toMatchObject({ status: 'interrupted' });
      expect((await chat.report({ status: 'failed', runId: chat.runId })).http).toBe(200);
      expect(await chat.seen()).toMatchObject({ status: 'failed' });
    });
  });
});
