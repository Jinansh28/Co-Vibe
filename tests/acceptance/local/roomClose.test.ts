import { describe, expect, it, vi } from 'vitest';
import { createFixture, until } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { startLocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 60_000 });

/** BUG-038. Node waits up to ten seconds for the answer and then reports code 1006. */
describe('SIMULATED: a client closes its connection to a room', () => {
  it.each<[label: string, how: [code?: number, reason?: string], answer: number]>([
    ['with a code', [1000], 1000],
    ['with a code and a reason of its own', [4001, 'moved to another tab'], 4001],
    ['without a code', [], 1000],
  ])('answers at once if it closes %s', async (_label, how, code) => {
    const worker = await startLocalWorker();
    try {
      const fixture = await createFixture(worker.target);
      try {
        const alice = await fixture.identity('Alice');
        const project = await fixture.project(alice, 'close');
        const workspaceId = await fixture.workspace(alice, project.id);
        const staying = await openRoom(fixture, alice, workspaceId);

        const url = new URL(`/api/v1/workspaces/${workspaceId}/room`, fixture.api);
        url.protocol = 'ws:';
        url.searchParams.set('token', alice.token);
        const leaving = new WebSocket(url);
        await new Promise((resolve) =>
          leaving.addEventListener('message', resolve, { once: true })
        );
        const started = Date.now();
        const closed = new Promise<CloseEvent>((resolve) =>
          leaving.addEventListener('close', resolve, { once: true })
        );
        leaving.close(...how);
        const { code: answered, wasClean } = await closed;
        expect({ answered, wasClean }).toEqual({ answered: code, wasClean: true });
        expect(Date.now() - started).toBeLessThan(3_000);

        // The room goes on for everyone else.
        staying.insert('still here');
        await staying.settled();
        expect(staying.closed).toBeUndefined();
        const next = await openRoom(fixture, alice, workspaceId);
        expect(next.text()).toBe('still here');

        // Closing does not discard what was sent just before.
        next.insert(', last words');
        next.close();
        await until('the last edit', () => staying.text() === 'still here, last words');
        staying.close();
      } finally {
        await fixture.cleanup();
      }
    } finally {
      await worker.stop();
    }
  });
});
