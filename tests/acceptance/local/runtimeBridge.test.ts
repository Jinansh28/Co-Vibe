import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, pause, until } from '../fixture.ts';
import { git, propose } from '../runtimes.ts';
import { withTwoRuntimes } from '../scenarios/independentRuntimes.ts';
import { startLocalWorker } from './localWorker.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

/** The computer changes first. Then the Worker saves what happened, and that can fail. */
describe('SIMULATED: work on the computer that the database fails to save (BUG-030)', () => {
  it('reports it, and a repeated request saves it without doing the work twice', () =>
    withLocalRuntimes(async ({ fixture, workspaceId, alice }, { supabase }) => {
      const route = `/api/v1/workspaces/${workspaceId}`;
      const post = async (path: string, body: object = {}) => {
        const response = await fixture.post(alice.actor, path, body);
        const answer = (await response.json()) as Record<string, any>;
        return { ...answer, status: answer.status ?? response.status } as Record<string, any>;
      };
      const only = async (table: string, id: string) => (await fixture.rows(table, { id }))[0];
      await until(
        'the runtime to connect',
        async () => (await fixture.request(alice.actor, `${route}/status`)).status === 200
      );

      // A branch name.
      const switchBranch = () => post(`${route}/branch`, { branchName: 'renamed' });
      for (const [fault, status] of [
        ['http-500', 503],
        ['network', 504],
      ] as const) {
        supabase.fail('workspaces', ['PATCH'], fault);
        expect(await switchBranch()).toMatchObject({
          status,
          success: false,
          code: 'BRANCH_NOT_SAVED',
          branch: 'renamed',
        });
        expect(supabase.hits).toBe(1);
        supabase.recover();
        // Git keeps its new branch, and nothing claims that the database has it.
        expect(git(alice.computer.root, 'branch', '--show-current')).toBe('renamed');
        expect((await only('workspaces', workspaceId)).active_branch).toBe('main');
      }
      expect(await switchBranch()).toMatchObject({ status: 200, success: true });
      expect((await only('workspaces', workspaceId)).active_branch).toBe('renamed');

      // An accepted change.
      const file = path.join(alice.computer.root, 'machine.txt');
      fs.writeFileSync(file, 'before\n');
      git(alice.computer.root, 'add', 'machine.txt');
      git(alice.computer.root, 'commit', '--quiet', '-m', 'Add a file');
      const proposal = await propose(alice.runtime, alice.grant, workspaceId, 'machine.txt');
      const { taskId, runId } = await post(`${route}/agent/tasks`, { prompt: 'Edit the file' });
      const proposed = await post(`/api/v1/agent/tasks/${taskId}/runs/${runId}/progress`, {
        state: 'AWAITING_APPROVAL',
        stepName: 'Diff Review',
        diffData: proposal,
      });
      expect(proposed.status).toBe(200);
      const accept = () => post(`/api/v1/changesets/${proposal.changeSetId}/accept`);
      const decision = async () => (await only('change_sets', proposal.changeSetId)).status;
      supabase.fail('change_sets', ['PATCH']);
      expect(await accept()).toMatchObject({
        status: 503,
        success: false,
        applied: true,
        code: 'DECISION_NOT_SAVED',
      });
      supabase.recover();
      expect(fs.readFileSync(file, 'utf8')).toBe(proposal.modifiedContent);
      expect(await decision()).toBe('pending');

      // The person keeps working before they accept again. Applying it twice would undo that.
      fs.writeFileSync(file, 'later work\n');
      expect(await post(`/api/v1/changesets/${proposal.changeSetId}/reject`)).toMatchObject({
        error: 'Conflict',
      });
      expect(await accept()).toMatchObject({ status: 'accepted', success: true });
      expect(await decision()).toBe('accepted');
      expect(await accept()).toMatchObject({ status: 'accepted', success: true });
      expect(fs.readFileSync(file, 'utf8')).toBe('later work\n');
    }));

  it('starts one agent run once, however often the request is repeated', () =>
    withLocalRuntimes(async ({ workspaceId, alice, model }) => {
      const run = (runId: string) =>
        alice.runtime
          .call(alice.grant, workspaceId, '/api/v1/agent/run', { prompt: 'Edit a.txt', runId })
          .then(async (response) => ({ status: response.status, text: await response.text() }));
      const runId = randomUUID();
      expect((await run(runId)).status).toBe(200);
      const requests = model.requests.length;
      expect((await run(runId)).status).toBe(409);
      expect(model.requests.length).toBe(requests);
      expect((await run(randomUUID())).status).toBe(200);
    }));
});

/** The real local Workers engine applies Cloudflare's rule about sharing sockets. */
describe('SIMULATED: runtime messages in the local Workers engine (TASK-061)', () => {
  const answers: number[] = [];
  beforeAll(async () => {
    const worker = await startLocalWorker();
    try {
      const fixture = await createFixture(worker.target);
      try {
        await withTwoRuntimes(fixture, async ({ workspaceId, alice }) => {
          const deadline = Date.now() + 8_000;
          while (Date.now() < deadline && answers.at(-1) !== 200) {
            const route = `/api/v1/workspaces/${workspaceId}/status`;
            answers.push((await fixture.request(alice.actor, route)).status);
            await pause(500);
          }
        });
      } finally {
        await fixture.cleanup();
      }
    } finally {
      await worker.stop();
    }
  });

  it('answers with an error, never with a false success', () => {
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.filter((status) => ![200, 503].includes(status))).toEqual([]);
    console.log(`SIMULATED_RUNTIME_BRIDGE: Git status answered HTTP ${[...new Set(answers)]}`);
  });

  it.fails('TASK-061 open, required but not true yet: Git status reaches the runtime', () =>
    expect(answers).toContain(200)
  );
});
