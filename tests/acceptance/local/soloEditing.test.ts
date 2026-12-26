import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { rootDir } from '../../../scripts/lib/guard.ts';
import { createFixture, pause, until, type Fixture } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

// The connection library of the web editor. It gives up after 30 seconds without any message.
const web = createRequire(path.join(rootDir, 'apps/web/package.json'));
const Y = web('yjs');
const { WebsocketProvider } = web('y-websocket');
const FILE = 'src/shared.ts';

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

it('SIMULATED: keeps the connection and every line of a person who works alone (BUG-054)', async () => {
  const alice = await fixture.identity('Alice');
  const project = await fixture.project(alice, 'solo');
  const workspaceId = await fixture.workspace(alice, project.id);
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(
    `${fixture.api.replace(/^http/, 'ws')}/api/v1/workspaces`,
    `${workspaceId}/room`,
    doc,
    { disableBc: true, params: { token: alice.token } }
  );
  let closed = 0;
  provider.on('connection-close', () => closed++);
  const lines: string[] = [];
  try {
    provider.awareness.setLocalStateField('user', { name: 'Alice' });
    await until('Alice to connect', () => provider.synced);
    // Longer than the 30 seconds, plus the 3 seconds between two looks at the clock.
    for (const end = Date.now() + 40_000; Date.now() < end; await pause(1_000)) {
      lines.push(`line ${lines.length}`);
      doc.getText(FILE).insert(doc.getText(FILE).length, `${lines.at(-1)}\n`);
    }
    expect(closed).toBe(0);
    expect(provider.wsconnected).toBe(true);
  } finally {
    provider.destroy();
  }
  await worker.restart();
  const reader = await openRoom(fixture, alice, workspaceId);
  expect(reader.text().trim().split('\n')).toEqual(lines);
  reader.close();
});
