import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, until, type Fixture, type Identity } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 45_000 });

/** Simulated: the real Worker and room in the local engine, with a fake Supabase. */
describe('SIMULATED: two first visits meet in one room (BUG-049)', () => {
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

  /** Sends the requests of the website: the list, then a creation, then the list again. */
  function visitor(actor: Identity, projectId: string) {
    const path = `/api/v1/projects/${projectId}/workspaces`;
    const list = async () =>
      ((await (await fixture.request(actor, path)).json()) as { workspaces: { id: string }[] })
        .workspaces;
    return {
      list,
      async create() {
        const response = await fixture.post(actor, path, {
          name: 'Main Workspace',
          activeBranch: 'main',
          onlyIfNone: true,
        });
        const { workspace } = (await response.json()) as { workspace: { id: string } };
        return { status: response.status, id: workspace.id, opens: (await list())[0].id };
      },
    };
  }

  it.each(['at the same moment', 'one save is slower', 'one request is later'] as const)(
    '%s',
    async (order) => {
      const label = order.replaceAll(' ', '');
      const alice = await fixture.identity(`Alice${label}`);
      const bob = await fixture.identity(`Bob${label}`);
      const project = await fixture.project(alice, label);
      await fixture.join(bob, project.joinCode);
      const [a, b] = [visitor(alice, project.id), visitor(bob, project.id)];
      expect([await a.list(), await b.list()]).toEqual([[], []]);

      let visits: Array<Awaited<ReturnType<typeof a.create>>>;
      if (order === 'at the same moment') visits = await Promise.all([a.create(), b.create()]);
      else if (order === 'one request is later') visits = [await a.create(), await b.create()];
      else {
        let bobs!: (typeof visits)[number];
        worker.supabase.interrupt('workspaces', 'POST', async () => void (bobs = await b.create()));
        visits = [await a.create(), bobs];
      }

      const rows = await fixture.rows('workspaces', { project_id: project.id });
      expect(rows).toHaveLength(1);
      expect(new Set(visits.flatMap(({ id, opens }) => [id, opens]))).toEqual(
        new Set([rows[0].id])
      );
      expect(visits.map(({ status }) => status).sort()).toEqual([200, 201]);

      const rooms = [
        await openRoom(fixture, alice, visits[0].opens),
        await openRoom(fixture, bob, visits[1].opens),
      ];
      rooms[0].insert('<from Alice>');
      rooms[1].insert('<from Bob>');
      await until('both edits to reach both people', () =>
        rooms.every((room) => ['<from Alice>', '<from Bob>'].every((t) => room.text().includes(t)))
      );
      await until('one document', () => rooms[0].hash() === rooms[1].hash());
      for (const room of rooms) await room.settled();
      for (const room of rooms) room.close();

      // Opening the project again leads to the same room, with both edits.
      await worker.restart();
      const again = await openRoom(fixture, bob, (await b.list())[0].id);
      expect(again.text()).toContain('<from Alice>');
      expect(again.text()).toContain('<from Bob>');
      again.close();
    }
  );
});
