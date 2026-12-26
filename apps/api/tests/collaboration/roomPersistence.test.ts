import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import { ROOM_SAVE_STATUS_MESSAGE } from '@co-vibe/protocol';
import { DOCUMENT_PART_BYTES, MAX_DOCUMENT_BYTES } from '../../src/durable-objects/roomDocument.js';
import { WorkspaceRoom } from '../../src/durable-objects/WorkspaceRoom.js';
import { ROOM_USER_HEADER, ROOM_WORKSPACE_HEADER } from '../../src/routes/workspaceWs.js';
import { inMemoryProjectService } from '../../src/services/projectService.js';
import { installWorkerSockets } from '../helpers/supabaseStub.js';

/**
 * Cloudflare's documented value limit for key-value-backed Durable Objects. Local workerd does
 * not enforce it, so this fixture applies it at the storage boundary. It is not hosted evidence.
 */
const HOSTED_VALUE_LIMIT = 128 * 1024;
const SAVED = [ROOM_SAVE_STATUS_MESSAGE, 1];
const NOT_SAVED = [ROOM_SAVE_STATUS_MESSAGE, 0];

describe('Room document persistence (BUG-029)', () => {
  let sockets: ReturnType<typeof installWorkerSockets>;
  let stored: Map<string, any>;
  let put: ReturnType<typeof vi.fn>;
  let log: ReturnType<typeof vi.spyOn>;
  let workspaceId: string;

  beforeEach(async () => {
    inMemoryProjectService.reset();
    const { project } = await inMemoryProjectService.createProject('editor', 'editor@test.dev', {
      name: 'Fixture',
    });
    await inMemoryProjectService.addMember(project.id, 'viewer', 'viewer@test.dev', 'viewer');
    const created = await inMemoryProjectService.createWorkspace(project.id, 'editor', {
      name: 'Fixture',
    });
    if (created.status !== 'ok') throw new Error('Failed to seed workspace');
    workspaceId = created.workspace.id;
    sockets = installWorkerSockets();
    stored = new Map();
    log = vi.spyOn(console, 'error').mockImplementation(() => {});
    put = vi.fn(async (key: string, value: unknown) => write(stored, key, value));
    failInTransaction = undefined;
  });

  /** Makes the storage fail at this step inside of a transaction. */
  let failInTransaction: 'put' | 'delete' | undefined;
  function write(map: Map<string, unknown>, key: string, value: any) {
    if (value.byteLength > HOSTED_VALUE_LIMIT)
      throw new RangeError(`Values cannot be larger than ${HOSTED_VALUE_LIMIT} bytes.`);
    map.set(key, value);
  }
  /** Like the real one: everything is written at the end, or nothing. */
  async function transaction(work: (storage: unknown) => Promise<void>) {
    const draft = new Map(stored);
    const failAt = (step: typeof failInTransaction) => {
      if (failInTransaction === step) throw new Error('fixture storage failure');
    };
    await work({
      put: async (entries: string | Record<string, unknown>, value?: unknown) => {
        const list = typeof entries === 'string' ? [[entries, value]] : Object.entries(entries);
        expect(list.length).toBeLessThanOrEqual(128);
        for (const [key, entry] of list) write(draft, key as string, entry);
        failAt('put');
      },
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) draft.delete(key);
        failAt('delete');
      },
    });
    stored.clear();
    for (const [key, value] of draft) stored.set(key, value);
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function createRoom() {
    const accepted: WebSocket[] = [];
    const room = new WorkspaceRoom(
      {
        id: { toString: () => 'fixture-room' },
        blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(),
        storage: {
          get: async (key: string | string[]) => {
            if (typeof key === 'string') return stored.get(key);
            expect(key.length).toBeLessThanOrEqual(128);
            return new Map(key.filter((k) => stored.has(k)).map((k) => [k, stored.get(k)]));
          },
          put,
          transaction,
          getAlarm: async () => null,
          setAlarm: async () => {},
        },
        acceptWebSocket: (socket: WebSocket) => accepted.push(socket),
        getWebSockets: () => accepted,
      } as unknown as DurableObjectState,
      {}
    );
    const join = async (userId = 'editor') => {
      const res = await room.fetch(
        new Request('https://room.test/room', {
          headers: {
            Upgrade: 'websocket',
            [ROOM_USER_HEADER]: userId,
            [ROOM_WORKSPACE_HEADER]: workspaceId,
          },
        })
      );
      expect(res.status).toBe(101);
      return sockets[sockets.length - 1];
    };
    return { room, join };
  }

  type Socket = (typeof sockets)[number];
  const statuses = (socket: Socket) =>
    socket.sent
      .map((frame) => Array.from(new Uint8Array(frame)))
      .filter(([type]) => type === ROOM_SAVE_STATUS_MESSAGE);
  const send = (room: WorkspaceRoom, socket: Socket, update: Uint8Array) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, update);
    return room.webSocketMessage(
      socket as unknown as WebSocket,
      encoding.toUint8Array(encoder).slice().buffer
    );
  };
  /** A document whose encoded state is exactly the requested size. */
  function documentOf(bytes: number, fill = (length: number) => 'x'.repeat(length)) {
    const build = (length: number) => {
      const doc = new Y.Doc();
      doc.clientID = 1;
      doc.getText('a.ts').insert(0, fill(length));
      return doc;
    };
    const overhead = Y.encodeStateAsUpdate(build(bytes)).byteLength - bytes;
    const doc = build(bytes - overhead);
    expect(Y.encodeStateAsUpdate(doc).byteLength).toBe(bytes);
    return doc;
  }
  const textIn = (state: Uint8Array | undefined) => {
    const doc = new Y.Doc();
    if (state) Y.applyUpdate(doc, state);
    return doc.getText('a.ts').length;
  };

  /** What people get from a room that was started again with the same storage. */
  async function afterRestart(): Promise<string> {
    const { room, join } = createRoom();
    const socket = await join();
    const request = encoding.createEncoder();
    encoding.writeVarUint(request, 0);
    syncProtocol.writeSyncStep1(request, new Y.Doc());
    await room.webSocketMessage(
      socket as unknown as WebSocket,
      encoding.toUint8Array(request).slice().buffer
    );
    const reply = decoding.createDecoder(new Uint8Array(socket.sent[1]));
    expect(decoding.readVarUint(reply)).toBe(0);
    const reloaded = new Y.Doc();
    syncProtocol.readSyncMessage(reply, encoding.createEncoder(), reloaded, null);
    return reloaded.getText('a.ts').toString();
  }

  it('saves a small document as one value, as before', async () => {
    const { room, join } = createRoom();
    await send(room, await join(), Y.encodeStateAsUpdate(documentOf(DOCUMENT_PART_BYTES)));
    expect([...stored.keys()]).toEqual(['docState']);
  });

  it.each([
    DOCUMENT_PART_BYTES + 1,
    HOSTED_VALUE_LIMIT,
    // One byte more was lost before.
    HOSTED_VALUE_LIMIT + 1,
    2 * DOCUMENT_PART_BYTES,
    1_000_000,
    MAX_DOCUMENT_BYTES,
  ])('saves and restores a document of %i bytes without a warning', async (bytes) => {
    const { room, join } = createRoom();
    const editor = await join();
    // Different everywhere, so a lost or exchanged part would show.
    const numbers = Array.from({ length: bytes / 6 + 1 }, (_, i) => String(1e5 + i)).join('');
    const doc = documentOf(bytes, (length) => numbers.slice(0, length));
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    expect(statuses(editor)).toEqual([]);
    expect(log).not.toHaveBeenCalled();
    expect((await afterRestart()) === doc.getText('a.ts').toString()).toBe(true);
  });

  it('follows a document that grows and becomes small again', async () => {
    const { room, join } = createRoom();
    const editor = await join();
    const doc = new Y.Doc();
    const text = doc.getText('a.ts');
    for (const length of [1_000, 500_000, 130_000, 300_000, 500]) {
      const change = `${length}:`.repeat(Math.ceil(length / 5)).slice(0, length);
      text.delete(0, text.length);
      text.insert(0, change);
      await send(room, editor, Y.encodeStateAsUpdate(doc));
      expect((await afterRestart()) === change).toBe(true);
    }
    // Nothing of the larger versions stays behind.
    expect([...stored.keys()]).toEqual(['docState']);
    expect(statuses(editor)).toEqual([]);
  });

  it('continues with a document that was saved before parts existed', async () => {
    const doc = documentOf(100_000);
    stored.set('docState', Y.encodeStateAsUpdate(doc));
    const { room, join } = createRoom();
    const editor = await join();
    doc.getText('a.ts').insert(0, 'y'.repeat(200_000));
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    expect((await afterRestart()) === doc.getText('a.ts').toString()).toBe(true);
  });

  it.each([
    ['put', 600_000],
    ['delete', 200_000],
  ] as const)('keeps the last version if a save fails at %s', async (step, length) => {
    const { room, join } = createRoom();
    const editor = await join();
    const doc = new Y.Doc();
    const text = doc.getText('a.ts');
    text.insert(0, 'a'.repeat(400_000));
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    failInTransaction = step;
    text.delete(0, 400_000);
    text.insert(0, 'b'.repeat(length));
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    expect(statuses(editor)).toEqual([NOT_SAVED]);
    expect((await afterRestart()) === 'a'.repeat(400_000)).toBe(true);

    failInTransaction = undefined;
    text.insert(0, 'c');
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    expect(statuses(editor)).toEqual([NOT_SAVED, SAVED]);
    expect((await afterRestart()) === `c${'b'.repeat(length)}`).toBe(true);
  });

  it.each([
    ['is missing', () => stored.delete('docPart:1')],
    ['is too short', () => stored.set('docPart:1', new Uint8Array(5))],
    ['is too long', () => stored.set('docPart:1', new Uint8Array(HOSTED_VALUE_LIMIT))],
  ])('does not open a room if a part %s, and changes nothing', async (_label, damage) => {
    const { room, join } = createRoom();
    await send(room, await join(), Y.encodeStateAsUpdate(documentOf(400_000)));
    damage();
    const before = new Map(stored);
    let start: Promise<void> | undefined;
    new WorkspaceRoom(
      {
        blockConcurrencyWhile: (fn: () => Promise<void>) => (start = fn()),
        storage: {
          get: async (key: string | string[]) =>
            typeof key === 'string'
              ? stored.get(key)
              : new Map(key.filter((k) => stored.has(k)).map((k) => [k, stored.get(k)])),
        },
      } as unknown as DurableObjectState,
      {}
    );
    // The engine then ends the object, and the next request tries again.
    await expect(start).rejects.toThrow('incomplete');
    expect(stored).toEqual(before);
  });

  it('tells everyone when a document is above the maximum and is not saved', async () => {
    const { room, join } = createRoom();
    const [editor, viewer] = [await join(), await join('viewer')];
    const doc = documentOf(MAX_DOCUMENT_BYTES + 1);
    await send(room, editor, Y.encodeStateAsUpdate(doc));

    // The size does not stop delivery. Only the stored copy is missing.
    const delivered = decoding.createDecoder(new Uint8Array(viewer.sent[1]));
    expect(decoding.readVarUint(delivered)).toBe(0);
    const received = new Y.Doc();
    syncProtocol.readSyncMessage(delivered, encoding.createEncoder(), received, null);
    expect(received.getText('a.ts').length).toBe(doc.getText('a.ts').length);
    expect([...stored.keys()]).toEqual([]);
    for (const socket of [editor, viewer]) {
      expect(statuses(socket)).toEqual([NOT_SAVED]);
      expect(socket.closed).toBeUndefined();
    }
    expect(log).toHaveBeenCalledWith(
      'WorkspaceRoom document was not saved',
      expect.objectContaining({ roomId: 'fixture-room', bytes: MAX_DOCUMENT_BYTES + 1 })
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('xxx');

    expect(statuses(await join())).toEqual([NOT_SAVED]);
    // This is the loss the warning is about: a restarted room has nothing to load.
    expect(await afterRestart()).toBe('');
  });

  it('keeps the last saved copy and clears the warning once a save succeeds', async () => {
    const { room, join } = createRoom();
    const editor = await join();
    const doc = documentOf(1024);
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    const saved = stored.get('docState');

    doc.getText('a.ts').insert(0, 'y'.repeat(MAX_DOCUMENT_BYTES));
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    expect(stored.get('docState')).toBe(saved);
    expect(statuses(editor)).toEqual([NOT_SAVED]);

    doc.getText('a.ts').delete(0, MAX_DOCUMENT_BYTES);
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    expect(statuses(editor)).toEqual([NOT_SAVED, SAVED]);
    expect(textIn(stored.get('docState'))).toBe(doc.getText('a.ts').length);
    expect(statuses(await join())).toEqual([]);
  });

  it('never overlaps saves, so the last status describes the newest document', async () => {
    let finishFirst!: () => void;
    put
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finishFirst = resolve)))
      .mockRejectedValueOnce(new Error('fixture storage failure'));
    const { room, join } = createRoom();
    const editor = await join();
    const first = send(room, editor, Y.encodeStateAsUpdate(documentOf(100)));
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const second = send(room, editor, Y.encodeStateAsUpdate(documentOf(200)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(put).toHaveBeenCalledTimes(1);
    finishFirst();
    await Promise.all([first, second]);
    expect(put).toHaveBeenCalledTimes(2);
    expect(statuses(editor)).toEqual([NOT_SAVED]);
  });

  it('ignores a save status sent by a client', async () => {
    const { room, join } = createRoom();
    const [editor, peer] = [await join(), await join()];
    await room.webSocketMessage(editor as unknown as WebSocket, new Uint8Array(NOT_SAVED).buffer);
    expect(statuses(peer)).toEqual([]);
  });
});
