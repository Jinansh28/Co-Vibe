import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkGrantWithWorker } from '../../../apps/runtime/src/server/runtimePairing.js';
import { WorkerClient } from '../../../apps/runtime/src/server/workerClient.js';
import { createFixture, pause, until, type Fixture, type Identity } from '../fixture.ts';
import { git } from '../runtimes.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';
import { pairScriptedRuntime } from './scriptedRuntime.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

/** The shipped runtime in its own process, with the WebSocket of Node and the real Worker. */
describe('SIMULATED: a Worker outage longer than the first retry (BUG-040)', () => {
  it('ends without a new pairing, and a commit from before it runs once', () =>
    withLocalRuntimes(async ({ fixture, workspaceId, alice, bob }, worker) => {
      const route = `/api/v1/workspaces/${workspaceId}`;
      const status = async (actor: Identity) =>
        (await fixture.request(actor, `${route}/status`)).status;
      const connected = () =>
        until(
          'both runtimes to connect',
          async () => (await status(alice.actor)) === 200 && (await status(bob.actor)) === 200
        );
      await connected();

      // Git waits for the locked branch, so the commit is still running when the Worker stops.
      const { root } = alice.computer;
      const lock = path.join(root, '.git', `${git(root, 'symbolic-ref', 'HEAD')}.lock`);
      git(root, 'config', 'core.filesRefLockTimeout', '60000');
      const before = git(root, 'rev-parse', 'HEAD');
      fs.writeFileSync(lock, '');
      fs.writeFileSync(path.join(root, 'work.txt'), 'work\n');
      const response = fixture
        .post(alice.actor, `${route}/commit`, { message: 'Once', stageAll: true })
        .then(
          ({ status }) => status,
          () => 'no answer'
        );
      await until('Git to start the commit', () =>
        fs.existsSync(path.join(root, '.git/HEAD.lock'))
      );
      await worker.restart(5_000);
      expect(await response).not.toBe(200);
      fs.rmSync(lock);

      await connected();
      const commits = () => git(root, 'log', '--format=%s', `${before}..HEAD`);
      await until('Git to finish the commit', () => commits() !== '');
      await pause(1_000);
      expect(commits()).toBe('Once');
    }));
});

it('SIMULATED: a runtime tells a removed member once why it stopped (BUG-055)', () =>
  withLocalRuntimes(async ({ fixture, projectId, workspaceId, alice, bob }) => {
    const status = async (actor: Identity) =>
      (await fixture.request(actor, `/api/v1/workspaces/${workspaceId}/status`)).status;
    await until('the runtime to connect', async () => (await status(bob.actor)) === 200);
    await fixture.removeMember(bob.actor, projectId);
    const said = () => bob.runtime.terminal().split('Your access was revoked.').length - 1;
    // The runtime reports to the Worker every 15 seconds, and learns it then.
    await until('the runtime to say why', () => said() > 0, 30_000);
    await pause(3_000);
    expect(said()).toBe(1);
    expect(bob.runtime.terminal()).toContain(workspaceId);
    expect(alice.runtime.terminal()).not.toContain('Disconnected from workspace');
    expect(await status(alice.actor)).toBe(200);
  }));

describe('SIMULATED: a runtime that the Worker does not accept (BUG-040)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
    bob = await fixture.identity('Bob');
  });
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  it('keeps trying while the database is unavailable, and stops once access is revoked', async () => {
    const project = await fixture.project(alice, 'reconnect');
    const workspaceId = await fixture.workspace(alice, project.id);
    await fixture.join(bob, project.joinCode);
    await fixture.setRole(bob, project.id, 'editor');
    const { token } = await pairScriptedRuntime(fixture, bob, workspaceId);
    let attempts = 0;
    class Counted extends WebSocket {
      constructor(...args: [url: string, options?: never]) {
        attempts++;
        super(...args);
      }
    }
    const client = new WorkerClient({
      workerUrl: `${fixture.api.replace(/^http/, 'ws')}/ws/runtime`,
      token,
      grant: JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()),
      reconnectBackoffMs: [100, 200],
      checkAccess: () => checkGrantWithWorker(new URL(fixture.api), token),
      webSocketCtor: Counted as unknown as typeof WebSocket,
    });
    try {
      worker.supabase.fail('project_members', ['GET']);
      client.connect();
      await until('several attempts', () => attempts >= 4);
      expect(client.getState()).toBe('reconnecting');
      worker.supabase.recover();
      await until('the runtime to connect', () => client.getState() === 'connected');

      await fixture.removeMember(bob, project.id);
      await worker.restart();
      await until('the runtime to stop', () => client.getState() === 'closed');
      expect(client.getStopReason()).toBe('refused');
      const stoppedAt = attempts;
      await pause(1_000);
      expect(attempts).toBe(stoppedAt);
    } finally {
      worker.supabase.recover();
      client.disconnect();
    }
  });
});
