import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, pause, until, type Fixture } from '../fixture.ts';
import { ACCESS_DENIED, connectionStatus, openRoom, TRY_AGAIN } from '../roomClient.ts';
import { memberRemovalScenario } from '../scenarios/memberRemoval.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 45_000, hookTimeout: 45_000 });

/** Simulated: the real Worker and room in the local engine, with a fake Supabase. */
describe('SIMULATED: live member removal (BUG-026)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
  });
  afterEach(() => worker.supabase.recover());
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  it('refuses every edit typed after an active editor was removed', async () => {
    const result = await memberRemovalScenario(fixture, () => worker.restart());
    expect(result.refusedAfterRemoval).toBeGreaterThan(0);
  });

  it('refuses them when the membership check is slow', async () => {
    // The check for one batch is still running when the removal is committed.
    worker.supabase.delayMembership(150);
    try {
      const slow = await createFixture(worker.target);
      try {
        const result = await memberRemovalScenario(slow);
        expect(result.refusedAfterRemoval).toBeGreaterThan(0);
      } finally {
        await slow.cleanup();
      }
    } finally {
      worker.supabase.delayMembership(0);
    }
  });

  describe('database outage', () => {
    let alice: Awaited<ReturnType<Fixture['identity']>>;
    let bob: typeof alice;
    let projectId: string;
    let workspaceId: string;
    beforeAll(async () => {
      alice = await fixture.identity('OutageAlice');
      bob = await fixture.identity('OutageBob');
      const project = await fixture.project(alice, 'outage');
      projectId = project.id;
      workspaceId = await fixture.workspace(alice, projectId);
      await fixture.join(bob, project.joinCode);
    });

    it('holds edits through a short outage and then saves them', async () => {
      const a = await openRoom(fixture, alice, workspaceId);
      const b = await openRoom(fixture, bob, workspaceId);
      worker.supabase.fail('project_members', ['GET']);
      a.insert('<during a short outage>');
      await until('a check to fail', () => worker.supabase.hits > 0);
      await pause(200);
      expect(b.received('<during a short outage>')).toBe(false);
      worker.supabase.recover();
      await until('the edit to arrive', () => b.text().includes('<during a short outage>'));
      expect([a.closed, b.closed]).toEqual([undefined, undefined]);
      a.close();
      b.close();
    });

    it.each(['http-500', 'network'] as const)(
      'asks clients to retry after a long outage and revokes nothing (%s)',
      async (kind) => {
        const a = await openRoom(fixture, alice, workspaceId);
        const b = await openRoom(fixture, bob, workspaceId);
        const edit = `<typed in a long outage, ${kind}>`;
        worker.supabase.fail('project_members', ['GET'], kind);
        a.insert(edit);
        await until('the room to give up', () => a.closed);
        // 1013 means "try again later". 4403 would tell the client that access was removed.
        expect(a.closed!.code).toBe(TRY_AGAIN);
        expect(b.received(edit)).toBe(false);
        expect(await connectionStatus(fixture, alice, workspaceId)).toBe(503);
        worker.supabase.recover();

        const again = await a.reconnect();
        await until('the kept edit to arrive', () => b.text().includes(edit));
        expect(again.closed).toBeUndefined();
        again.close();
        b.close();
        await worker.restart();
        const reader = await openRoom(fixture, bob, workspaceId);
        expect(reader.text()).toContain(edit);
        reader.close();
      }
    );

    it('still refuses a member who was removed during the outage', async () => {
      const a = await openRoom(fixture, alice, workspaceId);
      const b = await openRoom(fixture, bob, workspaceId);
      // Only the room's query fails, so the removal itself can be committed.
      worker.supabase.fail('project_members', ['GET']);
      b.insert('<typed before the removal, checked after it>');
      await until('a check to fail', () => worker.supabase.hits > 0);
      await fixture.removeMember(bob, projectId);
      worker.supabase.recover();
      await until('the room to close the removed member', () => b.closed);
      expect(b.closed!.code).toBe(ACCESS_DENIED);
      await pause(200);
      expect(a.received('<typed before the removal, checked after it>')).toBe(false);
      a.close();
    });
  });
});
