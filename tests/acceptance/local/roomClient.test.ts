import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, until, type Fixture, type Identity } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 45_000, hookTimeout: 45_000 });

const VALUE_LIMIT = 20_000;

/**
 * The room passes on a member's reply to its greeting. That frame has the same type as the room's
 * own answer to a request, so the test client must not take one for the other.
 */
describe('SIMULATED: the room client waits for the room itself', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  beforeAll(async () => {
    worker = await startLocalWorker({ storage: 'key-value', valueLimit: VALUE_LIMIT });
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
    bob = await fixture.identity('Bob');
  });
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  /** A room, and Bob's connection to it, which sends his reply only when the test says so. */
  async function roomWithBob(label: string) {
    const project = await fixture.project(alice, label);
    const workspaceId = await fixture.workspace(alice, project.id);
    await fixture.join(bob, project.joinCode);
    const url = new URL(`/api/v1/workspaces/${workspaceId}/room`, fixture.api);
    url.protocol = 'ws:';
    url.searchParams.set('token', bob.token);
    const socket = new WebSocket(url);
    await until('Bob to connect', () => socket.readyState === WebSocket.OPEN);
    return {
      workspaceId,
      /** A sync step 2 frame with an empty update: Bob has nothing that the room lacks. */
      reply: () => socket.send(new Uint8Array([0, 1, 2, 0, 0])),
      leave: () => socket.close(1000),
    };
  }

  const checks = () =>
    worker.supabase.requests.filter((line) => line === 'GET /rest/v1/project_members').length;
  /** Makes each membership check slow, so the test knows which batch the room is working on. */
  async function withSlowChecks(use: () => Promise<void>) {
    worker.supabase.delayMembership(400);
    try {
      await use();
    } finally {
      worker.supabase.delayMembership(0);
    }
  }

  it('settles only after the room handled its own edits', async () => {
    const room = await roomWithBob('settled');
    const writer = await openRoom(fixture, alice, room.workspaceId);
    writer.insert('small');
    await writer.settled();
    expect(writer.saves).toEqual([]);

    await withSlowChecks(async () => {
      const before = checks();
      room.reply();
      await until("the room to check Bob's reply", () => checks() > before);
      // This edit waits for the next batch. Bob's reply arrives while it is still waiting.
      writer.insert('x'.repeat(VALUE_LIMIT));
      await writer.settled();
    });
    expect(writer.saves).toEqual([false]);
    writer.close();
    room.leave();
  });

  it('opens only after the room handled the edits that the client kept', async () => {
    const room = await roomWithBob('kept');
    const writer = await openRoom(fixture, alice, room.workspaceId);
    writer.insert('small');
    await writer.settled();
    writer.close();
    writer.insert('x'.repeat(VALUE_LIMIT));
    await withSlowChecks(async () => {
      // An edit that still waits when this returns is refused if the database fails next, and the
      // room then closes this connection. That ended the long outage test at times.
      const again = await writer.reconnect();
      expect(again.saves).toEqual([false]);
      again.close();
    });
    room.leave();
  });

  it('opens only after the room sent its document', async () => {
    const room = await roomWithBob('opened');
    const writer = await openRoom(fixture, alice, room.workspaceId);
    writer.insert('the document');
    await writer.settled();

    await withSlowChecks(async () => {
      const before = checks();
      const opening = openRoom(fixture, alice, room.workspaceId);
      // Bob's reply waits behind Alice's second connection, and is handled before her request.
      await until('the room to check the new connection', () => checks() > before);
      room.reply();
      const reader = await opening;
      expect(reader.text()).toBe('the document');
      reader.close();
    });
    writer.close();
    room.leave();
  });
});
