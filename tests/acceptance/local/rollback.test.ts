import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rootDir } from '../../../scripts/lib/guard.ts';
import { createFixture, until, type Fixture, type Identity } from '../fixture.ts';
import { openRoom, type RoomClient } from '../roomClient.ts';
import { makeTempDir, removeTempDir } from '../runtimes.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/** What production runs until the next update, and what a rollback would publish. */
const PRODUCTION = 'a949efd5f8971dc0077a17bc531e3f8012963edb';

/**
 * Simulated: both real Workers take turns in the local engine and share the stored rooms, as they
 * would in an update and a rollback. The database is a fake.
 */
describe('SIMULATED: an update from production and the way back lose no text', () => {
  let old: string;
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  let workspaceId: string;
  beforeAll(async () => {
    old = makeTempDir('production');
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: rootDir, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      git('cat-file', '-e', `${PRODUCTION}^{commit}`);
    } catch {
      git('fetch', '--quiet', '--depth=1', 'origin', PRODUCTION);
    }
    const archive = path.join(old, 'source.tar');
    git('archive', `--output=${archive}`, PRODUCTION, 'apps/api', 'packages', 'tests/acceptance');
    execFileSync('tar', ['-xf', 'source.tar'], { cwd: old });
    expect(fs.existsSync(path.join(old, 'apps/api/src/durable-objects/saveSchedule.ts'))).toBe(
      false
    );
    worker = await startLocalWorker({ source: old });
    fixture = await createFixture(worker.target);
    [alice, bob] = [await fixture.identity('Alice'), await fixture.identity('Bob')];
    const project = await fixture.project(alice, 'rollback');
    workspaceId = await fixture.workspace(alice, project.id);
    await fixture.join(bob, project.joinCode);
    await fixture.setRole(bob, project.id, 'editor');
  });
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
    if (old) removeTempDir(old);
  });

  it.each([
    ['a short text', ''],
    ['a text that is stored in several parts', 'x'.repeat(3_000_000)],
  ])('%s', async (_name, start) => {
    const id = start
      ? await fixture.workspace(alice, (await fixture.project(alice, 'large')).id)
      : workspaceId;
    const people = [alice, start ? alice : bob];
    /** The old room does not answer when it is asked for a save, so somebody new has to see it. */
    const saved = async (text: string) => {
      const reader = await openRoom(fixture, alice, id);
      await until('the text to be saved', () => reader.text().includes(text));
      const all = reader.text();
      reader.close();
      return all;
    };
    await worker.restart(0, old);
    let clients: RoomClient[] = [];
    for (const person of people) clients.push(await openRoom(fixture, person, id));
    clients[0].insert(start);
    const lines: string[] = [];
    // Production now, the update, the rollback, and the update again.
    for (const [step, version] of [old, rootDir, old, rootDir].entries()) {
      if (step) {
        await worker.restart(0, version);
        // Nobody is connected yet, so this comes from the storage alone.
        const stored = await saved('');
        for (const line of lines) expect(stored).toContain(line);
        // Typed without a connection.
        clients.forEach((client, person) => {
          lines.push(`[offline ${step} ${person}]`);
          client.insert(lines.at(-1)!);
        });
        clients = await Promise.all(clients.map((client) => client.reconnect()));
      }
      clients.forEach((client, person) => {
        lines.push(`[online ${step} ${person}]`);
        client.insert(lines.at(-1)!);
      });
      for (const line of lines) await saved(line);
      await until('both people to have the same text', () =>
        clients.every(
          (client) =>
            client.hash() === clients[0].hash() && lines.every((l) => client.text().includes(l))
        )
      );
      if (version === rootDir) await clients[0].settled();
      const text = clients[0].text();
      expect(text).toHaveLength(start.length + lines.join('').length);
      for (const line of lines) expect(text.split(line)).toHaveLength(2);
    }
    for (const client of clients) client.close();
  });

  it('keeps projects and their longer collaboration codes usable', async () => {
    await worker.restart(0, rootDir);
    const project = await fixture.project(alice, 'new code');
    expect(project.joinCode).toHaveLength(10);
    await worker.restart(0, old);
    await fixture.join(bob, project.joinCode);
    const read = (id: string) => fixture.request(bob, `/api/v1/projects/${id}`);
    expect((await read(project.id)).status).toBe(200);
    const before = await fixture.project(alice, 'old code');
    expect(before.joinCode).toHaveLength(6);
    await worker.restart(0, rootDir);
    await fixture.join(bob, before.joinCode);
    expect((await read(before.id)).status).toBe(200);
  });
});
