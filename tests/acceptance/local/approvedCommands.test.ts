import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { until, type Identity } from '../fixture.ts';
import { git } from '../runtimes.ts';
import type { TwoRuntimes } from '../scenarios/independentRuntimes.ts';
import { startFakeDocker } from './fakeDocker.ts';
import type { LocalWorker } from './localWorker.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ testTimeout: 120_000 });

/**
 * The shipped runtime in its own process behind the real Worker in the local engine. The database,
 * the model and Docker are fakes, so this proves the order of approval and start, not isolation.
 */
describe('SIMULATED: a real runtime asks before it runs a command (TASK-062)', () => {
  let docker: Awaited<ReturnType<typeof startFakeDocker>>;
  const before = process.env.DOCKER_HOST;
  beforeAll(async () => {
    docker = await startFakeDocker(() => ({ stdout: 'it worked\n' }));
    process.env.DOCKER_HOST = docker.host;
  });
  afterAll(async () => {
    if (before === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = before;
    await docker?.stop();
  });

  async function setup({ fixture, workspaceId, alice }: TwoRuntimes, worker: LocalWorker) {
    docker.reset();
    const request = async (route: string, body?: object, actor: Identity = alice.actor) => {
      const response = body
        ? await fixture.post(actor, route, body)
        : await fixture.request(actor, route);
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
    const operations = () =>
      worker.supabase.tables.agent_operations.filter((row) => row.run_id === runId);
    return {
      operations,
      /** Starts the agent as the website does. Resolves with its events when it has ended. */
      async start(prompt: string) {
        await request(`/api/v1/workspaces/${workspaceId}/agent/tasks`, { prompt, taskId, runId });
        // An object, so that waiting for this function does not wait for the run.
        return {
          events: alice.runtime
            .call(alice.grant, workspaceId, '/api/v1/agent/run', { prompt, taskId, runId })
            .then(async (response) =>
              (await response.text())
                .trim()
                .split('\n')
                .map((line) => JSON.parse(line) as Record<string, any>)
            )
            .catch(() => null),
        };
      },
      async asked(count = 1) {
        await until('the request for approval', () => operations().length === count);
        return operations().at(-1)!;
      },
      decide: (
        decision: 'approve' | 'reject',
        { id, digest }: Record<string, any>,
        actor?: Identity
      ) => request(`/api/v1/agent/operations/${id}/${decision}`, { digest }, actor),
      cancel: () => request(`${task}/runs/${runId}/cancel`, {}),
      reconcile: () => request(`${task}/reconcile`, {}),
      async restart() {
        alice.runtime = await alice.computer.start();
        alice.grant = await alice.runtime.pair(alice.actor, workspaceId);
        await connected();
      },
    };
  }
  const RUN = 'Run ["node","shared.js"]';

  it('runs exactly what its owner approved, once, on a read-only copy', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { events } = await chat.start(RUN);
      const row = await chat.asked();
      expect(row).toMatchObject({ status: 'pending', requested_by: two.alice.actor.id });
      expect(docker.containers.size).toBe(0);
      expect((await chat.decide('approve', row, two.bob.actor)).http).toBe(403);
      expect((await chat.decide('approve', { ...row, digest: 'f'.repeat(64) })).http).toBe(409);
      expect(docker.commands).toEqual([]);

      const release = docker.hold();
      expect((await chat.decide('approve', row)).http).toBe(200);
      await until('the command to start', () => docker.commands.length === 1);
      expect(docker.commands).toEqual([['node', 'shared.js']]);
      const [{ config }] = docker.containers.values();
      expect(config).toMatchObject({ Image: docker.image, User: '10001' });
      expect(config.HostConfig).toMatchObject({ NetworkMode: 'none', ReadonlyRootfs: true });
      const [bind, ...others] = config.HostConfig.Binds as string[];
      expect(others).toEqual([]);
      expect(bind).toMatch(/:\/snapshot:ro$/);
      const snapshot = bind.replace(/:\/snapshot:ro$/, '');
      expect(fs.readdirSync(snapshot)).toEqual(['shared.txt']);
      expect(path.relative(two.alice.computer.root, snapshot)).toMatch(/^\.\./);
      release();

      expect((await events)!.at(-1)).toMatchObject({ state: 'SUCCESS' });
      expect(chat.operations()).toMatchObject([{ status: 'succeeded', exit_code: 0 }]);
      expect(two.model.answers.at(-1)).toContain('it worked');
      expect(docker.commands).toHaveLength(1);
      expect(docker.containers.size).toBe(0);
      expect(fs.existsSync(snapshot)).toBe(false);
    }));

  it('runs nothing that was rejected, and does not ask for it again', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { events } = await chat.start(RUN);
      expect((await chat.decide('reject', await chat.asked())).http).toBe(200);
      await events;
      expect(two.model.answers.at(-1)).toContain('decided not to run this');
      expect(chat.operations()).toMatchObject([{ status: 'rejected' }]);
      expect(docker.commands).toEqual([]);
    }));

  it('asks before the tests that it would run by itself, and says if they did not run', () =>
    withLocalRuntimes(async (two, worker) => {
      const { root } = two.alice.computer;
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ devDependencies: { vitest: '2' } })
      );
      git(root, 'add', 'package.json');
      git(root, 'commit', '--quiet', '-m', 'Tests');
      const chat = await setup(two, worker);
      const { events } = await chat.start('Edit shared.txt');
      const row = await chat.asked();
      expect(row.proposal).toMatchObject({
        tool: 'automatic_tests',
        command: ['npx', '--offline', 'vitest', 'run', '--reporter=json'],
      });
      expect(docker.commands).toEqual([]);
      await chat.decide('reject', row);
      expect((await events)!.at(-1)!.message).toContain('Not tested:');
      expect(docker.commands).toEqual([]);
    }));

  it('runs nothing after a restart if the approval was still open', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { events } = await chat.start(RUN);
      const row = await chat.asked();
      await two.alice.runtime.stop();
      await events;
      await chat.decide('approve', row);
      await chat.restart();
      expect((await chat.reconcile()).task).toMatchObject({ status: 'failed' });
      expect(chat.operations()).toMatchObject([{ status: 'cancelled' }]);
      expect((await chat.decide('approve', row)).http).toBe(409);
      expect(docker.commands).toEqual([]);
    }));

  it('repeats nothing after a crash during a command, and says that the result is unknown', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { events } = await chat.start(RUN);
      const release = docker.hold();
      await chat.decide('approve', await chat.asked());
      await until('the command to start', () => docker.commands.length === 1);
      await two.alice.runtime.stop();
      await events;
      await chat.restart();
      expect((await chat.reconcile()).task).toMatchObject({ status: 'failed' });
      release();
      expect(chat.operations()).toMatchObject([{ status: 'unknown', exit_code: null }]);
      expect(docker.commands).toHaveLength(1);
      await until('the sandbox to be removed', () => docker.containers.size === 0);
    }));

  it('stops the command of a cancelled run, and never confirms it as finished', () =>
    withLocalRuntimes(async (two, worker) => {
      const chat = await setup(two, worker);
      const { events } = await chat.start(RUN);
      const release = docker.hold();
      await chat.decide('approve', await chat.asked());
      await until('the command to start', () => docker.commands.length === 1);
      expect(await chat.cancel()).toMatchObject({ http: 200, status: 'cancelled' });
      expect(docker.containers.size).toBe(0);
      release();
      expect((await events)!.at(-1)).toMatchObject({ state: 'CANCELLED' });
      expect(chat.operations()).toMatchObject([{ status: 'stopped', exit_code: null }]);
    }));
});
