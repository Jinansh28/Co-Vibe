import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, until, type Fixture, type Identity } from '../fixture.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';
import { pairScriptedRuntime, type RuntimeSocket } from './scriptedRuntime.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

type Answer = Record<string, any> & { http: number };
/** Answers by method. `SILENT` never answers, and `{ error }` refuses. */
type Script = Record<string, (params: Record<string, any>) => unknown>;
const SILENT = Symbol('silent');

/**
 * Integration: the real Worker and Durable Objects in the local Workers engine, over real HTTP
 * and WebSockets. The database is a fake and the runtime is scripted, so a test can choose what
 * fails and when. `durableRuntime.test.ts` uses the real runtime process.
 */
describe('SIMULATED: runs, cancellations and review decisions survive failures (TASK-062)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  let mallory: Identity;
  const open: RuntimeSocket[] = [];
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
    bob = await fixture.identity('Bob');
    mallory = await fixture.identity('Mallory');
  });
  afterEach(() => {
    worker.supabase.recover();
    for (const runtime of open.splice(0)) runtime.close();
  });
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  const send = async (path: string, body: object = {}, actor = alice, method = 'POST') => {
    const response = await fetch(worker.target.api + path, {
      method,
      headers: { Authorization: `Bearer ${actor.token}`, 'Content-Type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
    return { ...((await response.json()) as object), http: response.status } as Answer;
  };

  /** A workspace that Alice owns and Bob can edit, with one saved run of Alice. */
  async function setup() {
    const project = await fixture.project(alice, 'durable');
    const workspaceId = await fixture.workspace(alice, project.id);
    await fixture.join(bob, project.joinCode);
    await fixture.setRole(bob, project.id, 'editor');
    const [taskId, runId] = [randomUUID(), randomUUID()];
    const created = await send(`/api/v1/workspaces/${workspaceId}/agent/tasks`, {
      prompt: 'Fix the login',
      taskId,
      runId,
    });
    expect(created.http).toBe(201);
    const task = `/api/v1/agent/tasks/${taskId}`;
    const row = async (table: string, id: string) => (await fixture.rows(table, { id }))[0];
    const progress = (event: object) => send(`${task}/runs/${runId}/progress`, event);
    return {
      project,
      workspaceId,
      taskId,
      runId,
      progress,
      started: () => progress({ state: 'EXECUTING', stepName: 'Thinking', message: '' }),
      succeed: () =>
        progress({ state: 'SUCCESS', stepName: 'Task Complete', message: 'The login works.' }),
      /** Saves a proposal as the website does, and returns its ID. */
      async propose(id = randomUUID()) {
        const event = { state: 'AWAITING_APPROVAL', stepName: 'Diff Review', message: '' };
        expect((await progress({ ...event, diffData: proposal(id) })).http).toBe(200);
        return id;
      },
      cancel: (actor = alice) => send(`${task}/runs/${runId}/cancel`, {}, actor),
      reconcile: (actor = alice) => send(`${task}/reconcile`, {}, actor),
      details: async (actor = alice) => (await send(task, {}, actor, 'GET')).task,
      run: () => row('agent_runs', runId),
      status: async () => (await row('agent_tasks', taskId)).status,
      change: (id: string) => row('change_sets', id),
      /** Connects a runtime that answers by script. */
      async connect(script: Script, actor = alice) {
        const runtime = await (await pairScriptedRuntime(fixture, actor, workspaceId)).connect();
        open.push(runtime);
        return serve(runtime, script);
      },
    };
  }
  const proposal = (changeSetId: string) => ({
    changeSetId,
    filePath: 'a.ts',
    originalContent: 'old\n',
    modifiedContent: 'new\n',
    patch: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n',
    baseRevision: 'a'.repeat(40),
    changedFiles: ['a.ts'],
  });
  function serve(runtime: RuntimeSocket, script: Script) {
    let next = 0;
    const answerAll = () => {
      for (; next < runtime.received.length; next++) {
        const { requestId, method, params } = runtime.received[next];
        const answer = script[method]?.(params);
        if (answer === SILENT) continue;
        const { error } = (answer ?? {}) as { error?: object };
        if (error) runtime.refuse(requestId, error);
        else runtime.answer(requestId, answer ?? {});
      }
    };
    const timer = setInterval(answerAll, 5);
    timer.unref();
    return {
      ...runtime,
      script,
      methods: () => runtime.received.map(({ method }) => method),
      params: (method: string) =>
        runtime.received.filter((request) => request.method === method).map(({ params }) => params),
      got: (method: string) =>
        until(`the runtime to receive ${method}`, () =>
          runtime.received.some((request) => request.method === method)
        ),
    };
  }
  /** Moves an approval into the past, so it cannot be on its way any more. */
  const age = (id: string) => {
    const change = worker.supabase.tables.change_sets.find((row) => row.id === id)!;
    change.updated_at = new Date(Date.now() - 60_000).toISOString();
  };

  describe('cancelling a run', () => {
    it('saves the request first, and says cancelled only after the runtime confirmed it', async () => {
      const chat = await setup();
      await chat.started();
      let savedBefore: unknown;
      await chat.connect({
        'agent.cancel': ({ runId }) => {
          const run = worker.supabase.tables.agent_runs.find((row) => row.id === runId);
          savedBefore = run?.cancel_requested_at;
          expect(run?.status).toBe('running');
          return { state: 'cancelled', message: 'The agent has stopped.' };
        },
      });
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
      expect(savedBefore).toBeTruthy();
      expect(await chat.run()).toMatchObject({ status: 'cancelled' });
      expect((await chat.run()).completed_at).toBeTruthy();
      expect(await chat.status()).toBe('cancelled');
    });

    it('cancels a run that never started', async () => {
      const chat = await setup();
      expect((await chat.run()).status).toBe('created');
      await chat.connect({ 'agent.cancel': () => ({ state: 'not_started' }) });
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
      expect(await chat.status()).toBe('cancelled');
    });

    it('does not call a run cancelled that is active on another computer', async () => {
      const chat = await setup();
      await chat.started();
      await chat.connect({ 'agent.cancel': () => ({ state: 'not_started' }) });
      expect(await chat.cancel()).toMatchObject({
        http: 202,
        status: 'cancelling',
        code: 'RUN_NOT_FOUND_HERE',
      });
      expect((await chat.run()).completed_at).toBeFalsy();
      expect(await chat.details()).toMatchObject({ cancelling: true });
    });

    it('gives repeated and simultaneous requests the same result', async () => {
      const chat = await setup();
      await chat.started();
      await chat.connect({ 'agent.cancel': () => ({ state: 'cancelled' }) });
      const answers = await Promise.all([chat.cancel(), chat.cancel(), chat.cancel()]);
      expect(answers.map(({ http, status }) => [http, status])).toEqual(
        Array(3).fill([200, 'cancelled'])
      );
      const run = await chat.run();
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
      expect(await chat.run()).toEqual(run);
    });

    it.each([
      ['http-500', 503],
      ['network', 504],
    ] as const)('promises nothing if the request cannot be saved (%s)', async (kind, http) => {
      const chat = await setup();
      await chat.started();
      const runtime = await chat.connect({ 'agent.cancel': () => ({ state: 'cancelled' }) });
      worker.supabase.fail('agent_runs', ['PATCH'], kind);
      expect((await chat.cancel()).http).toBe(http);
      worker.supabase.recover();
      expect(runtime.methods()).toEqual([]);
      expect((await chat.run()).cancel_requested_at).toBeFalsy();
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
    });

    it('delivers a saved request after the Worker restarts and the runtime returns', async () => {
      const chat = await setup();
      await chat.started();
      expect(await chat.cancel()).toMatchObject({
        http: 202,
        status: 'cancelling',
        code: 'RUNTIME_OFFLINE',
      });
      await worker.restart();
      expect(await chat.details()).toMatchObject({ cancelling: true, status: 'executing' });
      expect(await chat.reconcile()).toMatchObject({
        http: 200,
        task: { cancelling: true },
        unresolved: { code: 'RUNTIME_OFFLINE' },
      });

      const runtime = await chat.connect({
        'agent.cancel': () => ({ state: 'cancelled' }),
        'agent.status': ({ runs }) => ({ runs: { [runs[0].runId]: { state: 'cancelled' } } }),
      });
      expect(await chat.reconcile()).toMatchObject({
        http: 200,
        task: { status: 'cancelled', cancelling: false },
      });
      expect(runtime.methods()).toEqual(['agent.cancel', 'agent.status']);
    });

    it('stays unconfirmed while the runtime does not answer', async () => {
      const chat = await setup();
      await chat.started();
      await chat.connect({ 'agent.cancel': () => SILENT });
      expect(await chat.cancel()).toMatchObject({
        http: 202,
        status: 'cancelling',
        code: 'RUNTIME_TIMEOUT',
      });
      expect((await chat.run()).completed_at).toBeFalsy();
      expect(await chat.status()).toBe('executing');
    });

    it('stays unconfirmed if the connection is lost during the request', async () => {
      const chat = await setup();
      await chat.started();
      const runtime = await chat.connect({ 'agent.cancel': () => SILENT });
      const answer = chat.cancel();
      await runtime.got('agent.cancel');
      runtime.drop();
      expect(await answer).toMatchObject({ http: 202, code: 'RUNTIME_OUTCOME_UNKNOWN' });
      expect(await chat.details()).toMatchObject({ cancelling: true });
    });

    it('waits for a tool that is still running', async () => {
      const chat = await setup();
      await chat.started();
      const runtime = await chat.connect({ 'agent.cancel': () => ({ state: 'cancelling' }) });
      expect(await chat.cancel()).toMatchObject({ http: 202, code: 'STILL_STOPPING' });
      expect((await chat.run()).completed_at).toBeFalsy();
      const report = { state: 'cancelled' };
      runtime.script['agent.status'] = () => ({ runs: { [chat.runId]: report } });
      expect((await chat.reconcile()).task).toMatchObject({ status: 'cancelled' });
    });

    it('waits while an approved change of the run may still be changing files', async () => {
      const chat = await setup();
      const id = await chat.propose();
      const runtime = await chat.connect({
        'changeset.accept': () => SILENT,
        'agent.cancel': () => ({ state: 'cancelled' }),
        'agent.status': () => ({
          runs: { [chat.runId]: { state: 'cancelled' } },
          changeSets: { [id]: 'accepted' },
        }),
      });
      const accept = send(`/api/v1/changesets/${id}/accept`);
      await runtime.got('changeset.accept');
      expect(await chat.cancel()).toMatchObject({ http: 202, code: 'CHANGE_BEING_APPLIED' });
      expect((await chat.run()).completed_at).toBeFalsy();
      runtime.drop();
      expect(await accept).toMatchObject({ http: 504, status: 'applying' });

      // The files have the change, so cancelling the run does not undo it.
      await chat.connect(runtime.script);
      expect((await chat.reconcile()).task).toMatchObject({
        status: 'cancelled',
        changeSets: [{ id, status: 'accepted' }],
      });
    });

    it('accepts no change of a run that is being cancelled', async () => {
      const chat = await setup();
      const id = await chat.propose();
      const runtime = await chat.connect({
        'agent.cancel': () => ({ state: 'cancelling' }),
        'changeset.accept': () => ({ status: 'accepted' }),
      });
      await chat.cancel();
      expect(await send(`/api/v1/changesets/${id}/accept`)).toMatchObject({
        http: 409,
        code: 'RUN_CANCELLING',
      });
      expect(runtime.methods()).toEqual(['agent.cancel']);
      expect(await chat.change(id)).toMatchObject({ status: 'pending', decided_by: null });
    });

    it('reports the result of a run that finished first', async () => {
      const chat = await setup();
      const runtime = await chat.connect({ 'agent.cancel': () => ({ state: 'cancelled' }) });
      await chat.succeed();
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'completed' });
      expect(runtime.methods()).toEqual([]);
      expect(await chat.status()).toBe('completed');
    });

    it('keeps the first saved result when completion and cancellation race', async () => {
      const chat = await setup();
      await chat.started();
      worker.supabase.interrupt('agent_runs', 'PATCH', async () => {
        await chat.succeed();
      });
      await chat.connect({ 'agent.cancel': () => ({ state: 'completed' }) });
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'completed' });
      expect(await chat.run()).toMatchObject({ status: 'completed' });
      expect((await chat.run()).cancel_requested_at).toBeFalsy();
    });

    it('is not undone by a late completion or progress event', async () => {
      const chat = await setup();
      await chat.started();
      await chat.connect({ 'agent.cancel': () => ({ state: 'cancelled' }) });
      await chat.cancel();
      await chat.succeed();
      await chat.started();
      expect(await chat.run()).toMatchObject({ status: 'cancelled' });
      expect(await chat.status()).toBe('cancelled');
    });

    it('cannot be claimed by the website', async () => {
      const chat = await setup();
      const claim = { status: 'cancelled', runId: chat.runId };
      const path = `/api/v1/agent/tasks/${chat.taskId}/status`;
      expect((await send(path, claim, alice, 'PATCH')).http).toBe(400);
      expect(await chat.status()).toBe('planning');
    });
  });

  describe('deciding about a change', () => {
    it('sends the runtime everything it needs to apply a change that it has forgotten', async () => {
      const chat = await setup();
      const id = await chat.propose();
      const runtime = await chat.connect({ 'changeset.accept': () => ({ status: 'accepted' }) });
      expect(await send(`/api/v1/changesets/${id}/accept`)).toMatchObject({ http: 200 });
      const { patch, baseRevision, changedFiles } = proposal(id);
      expect(runtime.params('changeset.accept')).toMatchObject([
        { changeSetId: id, changeSet: { patch, baseRevision, changedFiles } },
      ]);
      expect(await chat.change(id)).toMatchObject({
        status: 'accepted',
        decided_by: alice.id,
        base_revision: baseRevision,
      });
    });

    it('is saved as approved before the runtime is asked, and as applied only afterwards', async () => {
      const chat = await setup();
      const id = await chat.propose();
      let before: unknown;
      await chat.connect({
        'changeset.accept': () => {
          before = worker.supabase.tables.change_sets.find((row) => row.id === id)?.status;
          return { status: 'accepted' };
        },
      });
      await send(`/api/v1/changesets/${id}/accept`);
      expect(before).toBe('applying');
      expect((await chat.change(id)).status).toBe('accepted');
    });

    it.each(['accept', 'reject'] as const)('saves no %s without a database', async (action) => {
      const chat = await setup();
      const id = await chat.propose();
      const runtime = await chat.connect({
        'changeset.accept': () => ({ status: 'accepted' }),
        'changeset.reject': () => ({ status: 'rejected' }),
      });
      worker.supabase.fail('change_sets', ['PATCH']);
      expect(await send(`/api/v1/changesets/${id}/${action}`)).toMatchObject({
        http: 503,
        code: 'WRITE_NOT_SAVED',
      });
      worker.supabase.recover();
      expect(runtime.methods()).not.toContain('changeset.accept');
      expect((await chat.change(id)).status).toBe('pending');
      expect(await send(`/api/v1/changesets/${id}/${action}`)).toMatchObject({ http: 200 });
    });

    it('answers repeated decisions the same way', async () => {
      const chat = await setup();
      const [accepted, rejected] = [await chat.propose(), await chat.propose()];
      const runtime = await chat.connect({
        'changeset.accept': () => ({ status: 'accepted' }),
        'changeset.reject': () => ({ status: 'rejected' }),
      });
      for (const [id, action] of [
        [accepted, 'accept'],
        [rejected, 'reject'],
      ]) {
        const decide = () => send(`/api/v1/changesets/${id}/${action}`);
        const answers = [...(await Promise.all([decide(), decide()])), await decide()];
        expect(answers.map(({ http, status }) => [http, status])).toEqual(
          Array(3).fill([200, `${action}ed`])
        );
        expect((await chat.change(id)).status).toBe(`${action}ed`);
      }
      // A saved rejection needs no runtime any more.
      expect(runtime.params('changeset.reject').length).toBeLessThanOrEqual(2);
    });

    it('lets only one win when approval and rejection race', async () => {
      const chat = await setup();
      const id = await chat.propose();
      const runtime = await chat.connect({
        'changeset.accept': () => ({ status: 'accepted' }),
        'changeset.reject': () => SILENT,
      });
      const reject = send(`/api/v1/changesets/${id}/reject`);
      await runtime.got('changeset.reject');
      expect(await send(`/api/v1/changesets/${id}/accept`)).toMatchObject({ http: 200 });
      runtime.answer(
        runtime.received.find(({ method }) => method === 'changeset.reject')!.requestId,
        { status: 'rejected' }
      );
      expect(await reject).toMatchObject({ http: 409, code: 'WRITE_CONFLICT' });
      expect((await chat.change(id)).status).toBe('accepted');
    });

    it('applies nothing for an approval that arrives after a rejection', async () => {
      const chat = await setup();
      const id = await chat.propose();
      const runtime = await chat.connect({ 'changeset.accept': () => ({ status: 'accepted' }) });
      expect((await send(`/api/v1/changesets/${id}/reject`)).http).toBe(200);
      expect(await send(`/api/v1/changesets/${id}/accept`)).toMatchObject({ http: 409 });
      // The rejection is saved between reading the change and claiming it.
      const second = await chat.propose();
      worker.supabase.interrupt('change_sets', 'PATCH', async () => {
        await send(`/api/v1/changesets/${second}/reject`);
      });
      expect(await send(`/api/v1/changesets/${second}/accept`)).toMatchObject({ http: 409 });
      expect(runtime.methods()).not.toContain('changeset.accept');
      expect((await chat.change(second)).status).toBe('rejected');
    });

    it('withdraws an approval that never reached a runtime', async () => {
      const chat = await setup();
      const id = await chat.propose();
      expect(await send(`/api/v1/changesets/${id}/accept`)).toMatchObject({
        http: 503,
        code: 'RUNTIME_OFFLINE',
      });
      expect(await chat.change(id)).toMatchObject({ status: 'pending', decided_by: null });
    });

    it('keeps an unknown result open, and never applies it by itself', async () => {
      const chat = await setup();
      const id = await chat.propose();
      const runtime = await chat.connect({ 'changeset.accept': () => SILENT });
      const accept = send(`/api/v1/changesets/${id}/accept`);
      await runtime.got('changeset.accept');
      runtime.drop();
      expect(await accept).toMatchObject({
        http: 504,
        code: 'RUNTIME_OUTCOME_UNKNOWN',
        status: 'applying',
      });
      await worker.restart();
      expect((await chat.details()).changeSets).toMatchObject([
        { id, status: 'applying', decidedByYou: true },
      ]);
      expect((await chat.details(bob)).changeSets).toMatchObject([{ decidedByYou: false }]);
      // Nobody can reject it, and nobody else can take it over.
      expect((await send(`/api/v1/changesets/${id}/reject`)).http).toBe(409);
      expect((await send(`/api/v1/changesets/${id}/accept`, {}, bob)).http).toBe(409);

      let state = 'none';
      const again = await chat.connect({
        'agent.status': ({ changeSets }) => {
          expect(changeSets).toMatchObject([{ changeSetId: id, patch: proposal(id).patch }]);
          return { runs: { [chat.runId]: { state: 'running' } }, changeSets: { [id]: state } };
        },
        'changeset.accept': () => ({ status: 'accepted' }),
      });
      const settled = async () => {
        const { unresolved } = await chat.reconcile();
        return [(await chat.change(id)).status, unresolved?.code];
      };
      // The approval might still be on its way.
      expect(await settled()).toEqual(['applying', 'CHANGESET_OUTCOME_UNKNOWN']);
      state = 'interrupted';
      age(id);
      expect(await settled()).toEqual(['applying', 'CHANGESET_OUTCOME_UNKNOWN']);
      state = 'none';
      expect(await settled()).toEqual(['pending', undefined]);
      expect(again.methods()).not.toContain('changeset.accept');

      // A person approves it again, and the runtime reports that it was applied.
      expect((await send(`/api/v1/changesets/${id}/accept`)).http).toBe(200);
    });

    it.each([
      ['a refused write', 'http-500'],
      ['a lost database', 'network'],
    ] as const)('says that files changed if the result is not saved (%s)', async (_name, kind) => {
      const chat = await setup();
      const id = await chat.propose();
      await chat.connect({
        'changeset.accept': () => ({ status: 'accepted' }),
        'agent.status': () => ({
          runs: { [chat.runId]: { state: 'completed', message: 'Done.' } },
          changeSets: { [id]: 'accepted' },
        }),
      });
      worker.supabase.interrupt('change_sets', 'PATCH', () =>
        worker.supabase.fail('change_sets', ['PATCH'], kind)
      );
      expect(await send(`/api/v1/changesets/${id}/accept`)).toMatchObject({
        applied: true,
        status: 'applying',
        code: 'DECISION_NOT_SAVED',
      });
      worker.supabase.recover();
      expect((await chat.change(id)).status).toBe('applying');
      expect((await chat.reconcile()).task).toMatchObject({
        status: 'accepted',
        changeSets: [{ id, status: 'accepted' }],
      });
    });

    it('never says that a conflict was applied', async () => {
      const chat = await setup();
      const id = await chat.propose();
      await chat.connect({
        'changeset.accept': () => ({
          error: { code: 'CHANGESET_CONFLICT', message: 'The file changed.', status: 409 },
        }),
      });
      expect(await send(`/api/v1/changesets/${id}/accept`)).toMatchObject({
        http: 409,
        status: 'conflicted',
      });
      expect((await chat.change(id)).status).toBe('conflicted');
      expect(await chat.status()).toBe('awaiting_review');
    });

    it('does not offer a proposal that could not be saved', async () => {
      const chat = await setup();
      const id = randomUUID();
      worker.supabase.fail('change_sets', ['POST']);
      const event = { state: 'AWAITING_APPROVAL', stepName: 'Diff Review', message: '' };
      const answer = await chat.progress({ ...event, diffData: proposal(id) });
      worker.supabase.recover();
      expect(answer.http).toBe(503);
      expect(await chat.details()).toMatchObject({ status: 'planning', changeSets: [] });
      expect((await send(`/api/v1/changesets/${id}/accept`)).http).toBe(404);
      await chat.propose(id);
      await chat.propose(id);
      expect((await chat.details()).changeSets).toHaveLength(1);
    });
  });

  describe('the status of a task', () => {
    it('waits for the review after the run has ended', async () => {
      const chat = await setup();
      const [first, second] = [await chat.propose(), await chat.propose()];
      await chat.connect({ 'changeset.accept': () => ({ status: 'accepted' }) });
      await chat.succeed();
      expect(await chat.run()).toMatchObject({ status: 'completed' });
      expect(await chat.status()).toBe('awaiting_review');
      await send(`/api/v1/changesets/${first}/accept`);
      expect(await chat.status()).toBe('awaiting_review');
      await send(`/api/v1/changesets/${second}/accept`);
      expect(await chat.status()).toBe('accepted');
    });

    it('survives simultaneous updates of the same run', async () => {
      const chat = await setup();
      const events = Array.from({ length: 6 }, () => chat.started());
      const answers = await Promise.all([...events, chat.succeed()]);
      expect(answers.map(({ http }) => http)).toEqual(Array(7).fill(200));
      expect(await chat.status()).toBe('completed');
      expect(await chat.run()).toMatchObject({ status: 'completed' });
    });
  });

  describe('recovering after a crash', () => {
    it('saves the result and the proposals that a closed browser never sent', async () => {
      const chat = await setup();
      await chat.started();
      await worker.restart();
      const ids = [randomUUID(), randomUUID()];
      await chat.connect({
        // The second proposal did not fit into the first answer.
        'agent.status': ({ runs }) => {
          // The second time, the run is final and only its proposals are left to ask about.
          if (!runs.length) return {};
          const missing = ids.filter((id) => !runs[0].savedChangeSets.includes(id));
          return {
            runs: {
              [chat.runId]: {
                state: 'completed',
                message: 'The login works.',
                proposals: missing.slice(0, 1).map(proposal),
                ...(missing.length > 1 ? { more: true } : {}),
              },
            },
          };
        },
      });
      for (let repeat = 0; repeat < 2; repeat++) {
        const { task, unresolved } = await chat.reconcile();
        expect(unresolved).toBeUndefined();
        expect(task).toMatchObject({ status: 'awaiting_review', runs: [{ status: 'completed' }] });
        expect(task.changeSets.map(({ id }: { id: string }) => id).sort()).toEqual([...ids].sort());
        expect(task.conversations.at(-1)).toMatchObject({ content: 'The login works.' });
        expect(task.conversations).toHaveLength(2);
      }
    });

    it('ends a run that the runtime lost', async () => {
      const chat = await setup();
      await chat.started();
      const report = {
        state: 'failed',
        message: 'The runtime stopped before this run had a result.',
      };
      await chat.connect({ 'agent.status': () => ({ runs: { [chat.runId]: report } }) });
      expect((await chat.reconcile()).task).toMatchObject({
        status: 'failed',
        runs: [{ status: 'failed', errorMessage: report.message }],
      });
    });

    it('says that it does not know, instead of guessing', async () => {
      const chat = await setup();
      await chat.started();
      const runtime = await chat.connect({
        'agent.status': () => ({ runs: { [chat.runId]: { state: 'unknown' } } }),
      });
      expect(await chat.reconcile()).toMatchObject({
        task: { status: 'interrupted' },
        unresolved: { code: 'RUN_NOT_FOUND_HERE' },
      });
      expect((await chat.run()).completed_at).toBeFalsy();
      runtime.script['agent.status'] = () => ({ runs: { [chat.runId]: { state: 'running' } } });
      expect((await chat.reconcile()).task).toMatchObject({ status: 'executing' });
      // The late result still counts.
      await chat.succeed();
      expect(await chat.status()).toBe('completed');
    });

    it('changes nothing while the database is unavailable', async () => {
      const chat = await setup();
      await chat.started();
      await chat.connect({
        'agent.status': () => ({
          runs: { [chat.runId]: { state: 'completed', message: 'Done.' } },
        }),
      });
      worker.supabase.fail('agent_runs', ['PATCH']);
      expect((await chat.reconcile()).http).toBe(503);
      worker.supabase.recover();
      expect(await chat.status()).toBe('executing');
      expect((await chat.reconcile()).task).toMatchObject({ status: 'completed' });
    });
  });

  describe('isolation', () => {
    it('lets only the person who started a run cancel it', async () => {
      const chat = await setup();
      await chat.started();
      const runtime = await chat.connect({ 'agent.cancel': () => ({ state: 'cancelled' }) });
      const bobs = await chat.connect({ 'agent.cancel': () => ({ state: 'cancelled' }) }, bob);
      expect(await chat.cancel(bob)).toMatchObject({ http: 403, code: 'NOT_YOUR_RUN' });
      expect(await chat.details(mallory)).toBeUndefined();
      expect((await chat.cancel(mallory)).http).toBe(403);
      expect((await chat.reconcile(mallory)).http).toBe(403);
      expect([...runtime.methods(), ...bobs.methods()]).toEqual([]);
      expect((await chat.run()).cancel_requested_at).toBeFalsy();
      // Bob sees whose run it is not, and no user IDs.
      const seen = await chat.details(bob);
      expect(seen.runs).toMatchObject([{ startedByYou: false }]);
      expect(JSON.stringify(seen)).not.toContain(alice.id);
    });

    it('asks no other runtime about the work of a person', async () => {
      const chat = await setup();
      await chat.started();
      const bobs = await chat.connect({ 'agent.status': () => ({}) }, bob);
      expect((await chat.reconcile(bob)).http).toBe(200);
      expect(bobs.methods()).toEqual([]);
      expect(await chat.reconcile()).toMatchObject({ unresolved: { code: 'RUNTIME_OFFLINE' } });
      expect(bobs.methods()).toEqual([]);
    });

    it('does not let a viewer cancel, check or decide', async () => {
      const chat = await setup();
      const id = await chat.propose();
      await fixture.setRole(bob, chat.project.id, 'viewer');
      expect((await chat.cancel(bob)).http).toBe(403);
      expect((await chat.reconcile(bob)).http).toBe(403);
      expect((await send(`/api/v1/changesets/${id}/accept`, {}, bob)).http).toBe(403);
      expect((await chat.change(id)).status).toBe('pending');
    });

    it('keeps two workspaces of one person apart', async () => {
      const [one, two] = [await setup(), await setup()];
      await one.started();
      await two.started();
      const id = await two.propose();
      await one.connect({ 'agent.cancel': () => ({ state: 'cancelled' }) });
      const other = await two.connect({});
      expect(await one.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
      expect(other.methods()).toEqual([]);
      expect(await two.run()).toMatchObject({ status: 'running' });
      expect(await two.status()).toBe('awaiting_review');
      expect((await two.change(id)).status).toBe('pending');
      // A run is only found through its own task.
      const mixed = `/api/v1/agent/tasks/${one.taskId}/runs/${two.runId}/cancel`;
      expect((await send(mixed)).http).toBe(404);
    });
  });
});
