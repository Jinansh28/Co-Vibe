import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, pause, until } from '../fixture.ts';
import { git } from '../runtimes.ts';
import { withTwoRuntimes } from '../scenarios/independentRuntimes.ts';
import { startLocalWorker } from './localWorker.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ hookTimeout: 90_000 });

/** Git changes the computer first. Then the Worker saves the new name for everyone else. */
describe('SIMULATED: a branch name that the database refuses to save (BUG-030)', () => {
  let status = 0;
  let savedName = '';
  let retry = { status: 0, savedName: '' };
  beforeAll(() =>
    withLocalRuntimes(async ({ fixture, workspaceId, alice }, { supabase }) => {
      const route = `/api/v1/workspaces/${workspaceId}`;
      const switchBranch = async () =>
        (await fixture.post(alice.actor, `${route}/branch`, { branchName: 'renamed' })).status;
      const saved = async () =>
        (await fixture.rows('workspaces', { id: workspaceId }))[0].active_branch;
      await until(
        'the runtime to connect',
        async () => (await fixture.request(alice.actor, `${route}/status`)).status === 200
      );
      supabase.fail('workspaces', ['PATCH']);
      status = await switchBranch();
      expect(supabase.hits).toBe(1);
      supabase.recover();
      savedName = await saved();
      // Git switched, so the computer and the database now disagree until someone retries.
      expect(git(alice.computer.root, 'branch', '--show-current')).toBe('renamed');
      retry = { status: await switchBranch(), savedName: await saved() };
    })
  );

  it('is not saved, and a retry saves it', () => {
    expect(savedName).toBe('main');
    expect(retry).toEqual({ status: 200, savedName: 'renamed' });
  });

  it.fails('BUG-030 open, required but not true yet: the answer says that it failed', () =>
    expect(status).toBeGreaterThanOrEqual(500)
  );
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
