import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { until } from '../fixture.ts';
import { git, propose } from '../runtimes.ts';
import type { TwoRuntimes } from '../scenarios/independentRuntimes.ts';
import type { LocalWorker } from './localWorker.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ testTimeout: 90_000 });

/**
 * The shipped runtime in its own process, with real files and Git, behind the real Worker in the
 * local Workers engine. The database and the AI model are fakes. No run needs Docker here.
 */
describe('SIMULATED: a real runtime cancels, applies and recovers (TASK-062)', () => {
  async function setup({ fixture, workspaceId, alice, model }: TwoRuntimes, worker: LocalWorker) {
    const request = async (route: string, body?: object) => {
      const response = body
        ? await fixture.post(alice.actor, route, body)
        : await fixture.request(alice.actor, route);
      const data = (await response.json()) as Record<string, any>;
      return { ...data, http: response.status } as Record<string, any> & { http: number };
    };
    const connected = () =>
      until(
        'the runtime to connect',
        async () => (await request(`/api/v1/workspaces/${workspaceId}/status`)).http === 200
      );
    await connected();
    const [taskId, runId] = [randomUUID(), randomUUID()];
    const task = `/api/v1/agent/tasks/${taskId}`;
    await request(`/api/v1/workspaces/${workspaceId}/agent/tasks`, {
      prompt: 'Edit shared.txt',
      taskId,
      runId,
    });
    const file = path.join(alice.computer.root, 'shared.txt');
    const row = (table: string, id: string) =>
      worker.supabase.tables[table].find((entry) => entry.id === id)!;
    return {
      request,
      connected,
      taskId,
      runId,
      text: () => fs.readFileSync(file, 'utf8'),
      write: (text: string) => fs.writeFileSync(file, text),
      run: () => row('agent_runs', runId),
      change: (id: string) => row('change_sets', id),
      progress: (event: object) => request(`${task}/runs/${runId}/progress`, event),
      cancel: () => request(`${task}/runs/${runId}/cancel`, {}),
      reconcile: () => request(`${task}/reconcile`, {}),
      /** Starts the agent as the website does. Resolves with its events when it has ended. */
      start: () =>
        alice.runtime
          .call(alice.grant, workspaceId, '/api/v1/agent/run', {
            prompt: 'Edit shared.txt',
            taskId,
            runId,
          })
          .then(async (response) => ({
            status: response.status,
            events: (await response.text())
              .trim()
              .split('\n')
              .map((line) => JSON.parse(line)),
          })),
      /** Waits until the agent is waiting for the model. */
      async busy() {
        const before = model.requests.length;
        const release = model.hold();
        return {
          release,
          reached: () => until('the agent to be busy', () => model.requests.length > before),
        };
      },
      /** Ends the process without a chance to clean up, as a crash does. */
      crash: () => alice.runtime.stop(),
      async restart() {
        alice.runtime = await alice.computer.start();
        alice.grant = await alice.runtime.pair(alice.actor, workspaceId);
        await connected();
      },
    };
  }

  it('stops a running agent, and starts it no second time', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { release, reached } = await chat.busy();
      const running = chat.start();
      await reached();
      const requests = two.model.requests.length;
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
      const { events } = await running;
      expect(events.at(-1)).toMatchObject({ state: 'CANCELLED' });
      expect(events.map(({ state }) => state)).not.toContain('AWAITING_APPROVAL');
      expect(chat.run()).toMatchObject({ status: 'cancelled' });
      release();
      expect((await chat.start()).status).toBe(409);
      expect(two.model.requests).toHaveLength(requests);
      expect(chat.text()).toBe('shared text\n');
      expect(git(two.alice.computer.root, 'worktree', 'list').split('\n')).toHaveLength(1);
    }));

  it('refuses a run that was cancelled before it arrived', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
      expect((await chat.start()).status).toBe(409);
      expect(two.model.requests).toEqual([]);
    }));

  it('finishes a cancellation after both the Worker and the runtime were restarted', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { release, reached } = await chat.busy();
      const running = chat.start().catch(() => 'lost');
      await reached();
      await chat.progress({ state: 'EXECUTING', stepName: 'Thinking', message: '' });
      await chat.crash();
      expect(await running).toBe('lost');
      release();
      expect(await chat.cancel()).toMatchObject({ http: 202, status: 'cancelling' });
      await worker.restart();
      expect(chat.run().status).toBe('running');
      expect(chat.run().completed_at).toBeFalsy();
      await chat.restart();
      expect(await chat.reconcile()).toMatchObject({ http: 200, task: { status: 'cancelled' } });
      expect(chat.run()).toMatchObject({ status: 'cancelled' });
      expect(git(two.alice.computer.root, 'worktree', 'list').split('\n')).toHaveLength(1);
      expect(chat.text()).toBe('shared text\n');
    }));

  it('ends a run as failed if the runtime crashed during it', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { release, reached } = await chat.busy();
      const running = chat.start().catch(() => 'lost');
      await reached();
      await chat.progress({ state: 'EXECUTING', stepName: 'Thinking', message: '' });
      expect((await chat.reconcile()).task).toMatchObject({ status: 'executing' });
      await chat.crash();
      await running;
      release();
      // Nothing is known yet, so nothing is saved, and the answer says why.
      expect(await chat.reconcile()).toMatchObject({
        task: { status: 'executing' },
        unresolved: { code: 'RUNTIME_OFFLINE' },
      });
      await chat.restart();
      expect((await chat.reconcile()).task).toMatchObject({ status: 'failed' });
    }));

  it('recovers the answer and the proposal of a run whose browser was closed', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      await chat.start();
      const { task, unresolved } = await chat.reconcile();
      expect(unresolved).toBeUndefined();
      expect(task).toMatchObject({ status: 'awaiting_review', runs: [{ status: 'completed' }] });
      expect(task.changeSets).toMatchObject([{ status: 'pending', changedFiles: ['shared.txt'] }]);
      const [{ id }] = task.changeSets;

      // The runtime forgets its proposals when it stops. The saved one can still be approved.
      await chat.crash();
      await chat.restart();
      expect(await chat.request(`/api/v1/changesets/${id}/accept`, {})).toMatchObject({
        http: 200,
        status: 'accepted',
      });
      expect(chat.text()).toBe('shared text - edited\n');
      expect(chat.change(id)).toMatchObject({ status: 'accepted' });
      expect((await chat.reconcile()).task).toMatchObject({ status: 'accepted' });
    }));

  it('settles an approval whose result was lost, without applying it again', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { alice, workspaceId } = two;
      const diffData = await propose(alice.runtime, alice.grant, workspaceId, 'shared.txt');
      const review = { state: 'AWAITING_APPROVAL', stepName: 'Diff Review', message: '', diffData };
      expect((await chat.progress(review)).http).toBe(200);
      const id = diffData.changeSetId;
      worker.supabase.interrupt('change_sets', 'PATCH', () =>
        worker.supabase.fail('change_sets', ['PATCH'])
      );
      expect(await chat.request(`/api/v1/changesets/${id}/accept`, {})).toMatchObject({
        applied: true,
        code: 'DECISION_NOT_SAVED',
      });
      worker.supabase.recover();
      expect(chat.change(id).status).toBe('applying');
      await chat.crash();
      await worker.restart();
      chat.write('later work\n');
      await chat.restart();
      const { task } = await chat.reconcile();
      expect(task.changeSets).toMatchObject([{ id, status: 'accepted' }]);
      expect(chat.text()).toBe('later work\n');
    }));

  it('lets one person cancel without touching the run of another', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { bob, workspaceId } = two;
      const { release, reached } = await chat.busy();
      const alices = chat.start();
      await reached();
      const requests = two.model.requests.length;
      // Even with the same run ID, Bob's computer has its own run.
      const bobs = bob.runtime
        .call(bob.grant, workspaceId, '/api/v1/agent/run', {
          prompt: 'Edit shared.txt',
          runId: chat.runId,
        })
        .then((response) => response.text());
      await until('both agents to be busy', () => two.model.requests.length > requests);
      const stop = `/api/v1/agent/tasks/${chat.taskId}/runs/${chat.runId}/cancel`;
      expect((await two.fixture.post(bob.actor, stop, {})).status).toBe(403);
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
      release();
      expect((await alices).events.at(-1)).toMatchObject({ state: 'CANCELLED' });
      expect(await bobs).toContain('"state":"SUCCESS"');
    }));
});
