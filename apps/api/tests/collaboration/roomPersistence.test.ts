import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import { ROOM_SAVE_STATUS_MESSAGE } from '@co-vibe/protocol';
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
  let stored: Map<string, Uint8Array>;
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
    put = vi.fn(async (key: string, value: Uint8Array) => {
      if (value.byteLength > HOSTED_VALUE_LIMIT)
        throw new RangeError(`Values cannot be larger than ${HOSTED_VALUE_LIMIT} bytes.`);
      stored.set(key, value);
    });
  });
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
          get: async (key: string) => stored.get(key),
          put,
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
  function documentOf(bytes: number) {
    const build = (length: number) => {
      const doc = new Y.Doc();
      doc.clientID = 1;
      doc.getText('a.ts').insert(0, 'x'.repeat(length));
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

  it('saves a document at the limit without a warning', async () => {
    const { room, join } = createRoom();
    const editor = await join();
    await send(room, editor, Y.encodeStateAsUpdate(documentOf(HOSTED_VALUE_LIMIT)));
    expect(stored.get('docState')?.byteLength).toBe(HOSTED_VALUE_LIMIT);
    expect(statuses(editor)).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it('tells everyone when a document one byte over the limit is not saved', async () => {
    const { room, join } = createRoom();
    const [editor, viewer] = [await join(), await join('viewer')];
    const doc = documentOf(HOSTED_VALUE_LIMIT + 1);
    await send(room, editor, Y.encodeStateAsUpdate(doc));

    // The size does not stop delivery. Only the stored copy is missing.
    const delivered = decoding.createDecoder(new Uint8Array(viewer.sent[1]));
    expect(decoding.readVarUint(delivered)).toBe(0);
    const received = new Y.Doc();
    syncProtocol.readSyncMessage(delivered, encoding.createEncoder(), received, null);
    expect(received.getText('a.ts').length).toBe(doc.getText('a.ts').length);
    expect(stored.has('docState')).toBe(false);
    for (const socket of [editor, viewer]) {
      expect(statuses(socket)).toEqual([NOT_SAVED]);
      expect(socket.closed).toBeUndefined();
    }
    expect(log).toHaveBeenCalledWith(
      'WorkspaceRoom document was not saved',
      expect.objectContaining({ roomId: 'fixture-room', bytes: HOSTED_VALUE_LIMIT + 1 })
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain('xxx');

    expect(statuses(await join())).toEqual([NOT_SAVED]);

    // This is the loss the warning is about: a restarted room has nothing to load.
    const restarted = createRoom();
    const late = await restarted.join();
    const request = encoding.createEncoder();
    encoding.writeVarUint(request, 0);
    syncProtocol.writeSyncStep1(request, new Y.Doc());
    await restarted.room.webSocketMessage(
      late as unknown as WebSocket,
      encoding.toUint8Array(request).slice().buffer
    );
    const reply = decoding.createDecoder(new Uint8Array(late.sent[1]));
    expect(decoding.readVarUint(reply)).toBe(0);
    const reloaded = new Y.Doc();
    syncProtocol.readSyncMessage(reply, encoding.createEncoder(), reloaded, null);
    expect(reloaded.getText('a.ts').length).toBe(0);
  });

  it('keeps the last saved copy and clears the warning once a save succeeds', async () => {
    const { room, join } = createRoom();
    const editor = await join();
    const doc = documentOf(1024);
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    const saved = stored.get('docState');

    doc.getText('a.ts').insert(0, 'y'.repeat(HOSTED_VALUE_LIMIT));
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    await send(room, editor, Y.encodeStateAsUpdate(doc));
    expect(stored.get('docState')).toBe(saved);
    expect(statuses(editor)).toEqual([NOT_SAVED]);

    doc.getText('a.ts').delete(0, HOSTED_VALUE_LIMIT);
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
