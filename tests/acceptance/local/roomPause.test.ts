import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createFixture, until, type Fixture } from '../fixture.ts';
import { runLoad } from '../load/roomLoad.ts';
import { openRoom } from '../roomClient.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let worker: LocalWorker;
let fixture: Fixture;
beforeAll(async () => {
  worker = await startLocalWorker();
  fixture = await createFixture(worker.target);
});
afterAll(async () => {
  await fixture?.cleanup();
  await worker?.stop();
});

/** A room whose owner has saved so much today that it saves only every 5 seconds. */
async function busyRoom(name: string) {
  const alice = await fixture.identity(`${name}Alice`);
  const bob = await fixture.identity(`${name}Bob`);
  const project = await fixture.project(alice, name);
  const workspaceId = await fixture.workspace(alice, project.id);
  await fixture.join(bob, project.joinCode);
  // Rows are counted for the owner in the database, which is not the ID of the sign-in.
  const [{ owner_id: owner }] = await fixture.rows('projects', { id: project.id });
  const answer = await worker.object(`owner:${owner}`, '/busy-owner');
  expect(await answer.json()).toEqual({ granted: 8000, used: 8000 });
  return { alice, bob, workspaceId };
}

it('SIMULATED: a room that saves every 5 seconds still delivers at once (BUG-093)', async () => {
  const { alice, bob, workspaceId } = await busyRoom('delivery');
  const result = await runLoad(
    {
      people: 2,
      editsPerSecond: 5,
      quietMs: 1000,
      warmupMs: 1000,
      measuredMs: 8000,
      settleMs: 2000,
      windowMs: 1000,
    },
    (index) => {
      const url = new URL(`/api/v1/workspaces/${workspaceId}/room`, fixture.api);
      url.protocol = 'ws:';
      url.searchParams.set('token', [alice, bob][index].token);
      return url;
    }
  );
  expect(result).toMatchObject({ missing: 0, closed: [] });
  const { count, p50, p95, max } = result.firstDelivery;
  fixture.report('PAUSED_ROOM_DELIVERY', `${count} edits, p50 ${p50}, p95 ${p95}, max ${max} ms`);
  // With the pause in the way, the median was above 2 seconds.
  expect(result.firstDelivery.p95).toBeLessThan(1000);
});

it('SIMULATED: an open browser gives the text back after a crash during the pause', async () => {
  const { alice, bob, workspaceId } = await busyRoom('crash');
  let editor = await openRoom(fixture, alice, workspaceId);
  const reader = await openRoom(fixture, bob, workspaceId);
  editor.insert('saved ');
  await editor.settled();
  editor.insert('only delivered');
  await until('the edit to arrive', () => reader.text() === 'saved only delivered');
  reader.close();
  await worker.object(workspaceId, '/crash').catch(() => {});
  await until('the connection to end', () => editor.closed);
  editor = await editor.reconnect();
  await editor.settled();
  editor.close();
  await worker.restart();
  const later = await openRoom(fixture, bob, workspaceId);
  expect(later.text()).toBe('saved only delivered');
  later.close();
});

it('SIMULATED: the last person who leaves during the pause loses nothing', async () => {
  const { alice, workspaceId } = await busyRoom('leaving');
  const editor = await openRoom(fixture, alice, workspaceId);
  editor.insert('first ');
  await editor.settled();
  // The pause is really active: the next confirmed save takes about 5 seconds.
  const from = performance.now();
  editor.insert('second ');
  await editor.settled();
  expect(performance.now() - from).toBeGreaterThan(3000);
  editor.insert('last');
  editor.close();
  // Much shorter than the pause.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await worker.restart();
  const later = await openRoom(fixture, alice, workspaceId);
  expect(later.text()).toBe('first second last');
  later.close();
});
