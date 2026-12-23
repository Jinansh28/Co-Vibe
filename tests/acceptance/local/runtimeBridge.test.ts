import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { pause, until } from '../fixture.ts';
import { git, propose } from '../runtimes.ts';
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
      // Without a saved approval, nothing is applied.
      supabase.fail('change_sets', ['PATCH']);
      expect(await accept()).toMatchObject({ status: 503, code: 'WRITE_NOT_SAVED' });
      supabase.recover();
      expect(fs.readFileSync(file, 'utf8')).toBe('before\n');
      expect(await decision()).toBe('pending');

      // The approval is saved, and the database fails before its result is.
      supabase.interrupt('change_sets', 'PATCH', () => supabase.fail('change_sets', ['PATCH']));
      expect(await accept()).toMatchObject({
        status: 'applying',
        success: false,
        applied: true,
        code: 'DECISION_NOT_SAVED',
      });
      supabase.recover();
      expect(fs.readFileSync(file, 'utf8')).toBe(proposal.modifiedContent);
      expect(await decision()).toBe('applying');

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

/** The whole path with the shipped runtime in its own process, real Git and the real Worker. */
describe('SIMULATED: the real runtime behind the real Worker (TASK-061)', () => {
  it('works again by itself after the Worker restarts', () =>
    withLocalRuntimes(async ({ fixture, workspaceId, alice, bob }, worker) => {
      const status = async (person: typeof alice) =>
        (await fixture.request(person.actor, `/api/v1/workspaces/${workspaceId}/status`)).status;
      const connected = () =>
        until(
          'both runtimes to connect',
          async () => (await status(alice)) === 200 && (await status(bob)) === 200
        );
      await connected();
      await worker.restart();
      // Nobody pairs again. Each runtime uses its existing grant.
      await connected();
    }));

  it('reports an interrupted commit as unknown and never runs it again', () =>
    withLocalRuntimes(async ({ fixture, workspaceId, alice }, worker) => {
      const route = `/api/v1/workspaces/${workspaceId}`;
      const status = async () => (await fixture.request(alice.actor, `${route}/status`)).status;
      const connected = () => until('the runtime to connect', async () => (await status()) === 200);
      await connected();

      // The hook keeps each commit running until the test releases it.
      const { root } = alice.computer;
      const [started, release] = ['started', 'release'].map((name) => path.join(root, '..', name));
      fs.writeFileSync(
        path.join(root, '.git/hooks/pre-commit'),
        '#!/bin/sh\ntouch ../started\nn=0\n' +
          'while [ ! -f ../release ] && [ $n -lt 100 ]; do sleep 0.2; n=$((n+1)); done\n',
        { mode: 0o755 }
      );
      const before = git(root, 'rev-parse', 'HEAD');
      const commits = () =>
        git(root, 'log', '--format=%s', `${before}..HEAD`).split('\n').filter(Boolean);
      const interrupt = async (message: string, fault: () => Promise<unknown>) => {
        fs.rmSync(started, { force: true });
        fs.rmSync(release, { force: true });
        fs.writeFileSync(path.join(root, `${message}.txt`), 'work\n');
        const response = fixture.post(alice.actor, `${route}/commit`, { message, stageAll: true });
        await until('Git to start the commit', () => fs.existsSync(started));
        await fault();
        const answer = await response;
        expect(answer.status).toBe(504);
        expect(await answer.json()).toMatchObject({ code: 'RUNTIME_OUTCOME_UNKNOWN' });
      };

      // The connection's owner fails while Git keeps running. The commit does succeed, which is
      // why the answer must not say that it failed.
      await interrupt('owner-lost', () =>
        worker.object(`runtime:${workspaceId}:${alice.actor.id}`, '/crash').catch(() => {})
      );
      expect(commits()).toEqual([]);
      fs.writeFileSync(release, '');
      await until('Git to finish the commit', () => commits().length === 1);
      await connected();
      expect(commits()).toEqual(['owner-lost']);

      // The runtime process ends. Windows ends its Git too, Linux lets Git continue.
      await interrupt('runtime-lost', () => alice.runtime.stop());
      fs.writeFileSync(release, '');
      expect(await status()).toBe(503);
      // A new process is a new runtime. It is offline until its owner pairs it.
      alice.runtime = await alice.computer.start();
      expect(await status()).toBe(503);
      alice.grant = await alice.runtime.pair(alice.actor, workspaceId);
      await connected();
      await pause(1_000);
      expect(commits().filter((message) => message === 'owner-lost')).toHaveLength(1);
      expect(commits().filter((message) => message === 'runtime-lost').length).toBeLessThan(2);
    }));
});
