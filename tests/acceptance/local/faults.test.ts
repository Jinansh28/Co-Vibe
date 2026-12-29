import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, type Fixture, type Identity } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** Fixes that staging cannot show: it does not fail on request, and nobody sees a save there. */
describe('SIMULATED: fixes of 2026-12-27 in the real Worker', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
  });
  afterEach(() => worker.supabase.recover());
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  it.each(['http-500', 'network'] as const)(
    'says that GitHub is still connected if the database fails (BUG-072, %s)',
    async (kind) => {
      await fixture.project(alice, 'github');
      const [{ id }] = await fixture.rows('users', { auth_user_id: alice.id });
      const { tables } = worker.supabase;
      tables.github_oauth_tokens = [
        { id: 'row', user_id: id, encrypted_token: 'x', iv: 'x', auth_tag: 'x' },
      ];
      const disconnect = () => fixture.request(alice, '/api/v1/auth/github', { method: 'DELETE' });
      worker.supabase.fail('github_oauth_tokens', ['DELETE'], kind);
      const refused = await disconnect();
      expect(worker.supabase.hits).toBeGreaterThan(0);
      expect(refused.status).toBeGreaterThanOrEqual(500);
      expect(await refused.text()).not.toMatch(/"ok":true|"connected":false/);
      expect(tables.github_oauth_tokens).toHaveLength(1);

      worker.supabase.recover();
      expect(await (await disconnect()).json()).toEqual({ ok: true, connected: false });
      expect(tables.github_oauth_tokens).toHaveLength(0);
    }
  );

  it('does not save again when a browser returns with nothing new (BUG-080)', async () => {
    const project = await fixture.project(alice, 'returning');
    const workspaceId = await fixture.workspace(alice, project.id);
    const writes = async () =>
      ((await (await worker.object(workspaceId, '/state')).json()) as { writes: number }).writes;
    const editor = await openRoom(fixture, alice, workspaceId);
    editor.insert('some text');
    await editor.settled();
    const before = await writes();
    expect(before).toBeGreaterThan(0);
    let client = editor;
    for (let i = 0; i < 5; i++) {
      client.close();
      client = await client.reconnect();
      await client.settled();
    }
    expect(await writes()).toBe(before);
    client.insert(' and more');
    await client.settled();
    expect(await writes()).toBeGreaterThan(before);
    client.close();
  });
});
