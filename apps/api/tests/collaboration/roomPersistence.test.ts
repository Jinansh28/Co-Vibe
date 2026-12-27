import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import {
  decodeRoomFill,
  encodeRoomFill,
  ROOM_ACCESS_DENIED_CLOSE,
  ROOM_SAVE_STATUS_MESSAGE,
} from '@co-vibe/protocol';
import { DOCUMENT_PART_BYTES, MAX_DOCUMENT_BYTES } from '../../src/durable-objects/roomDocument.js';
import {
  MAX_OWNER_ROWS_PER_DAY,
  NEAR_LIMIT_ROWS,
  OWNER_ROWS_PATH,
  type OwnerRowsAnswer,
} from '../../src/durable-objects/ownerRows.js';
import { WorkspaceRoom } from '../../src/durable-objects/WorkspaceRoom.js';
import { ROOM_USER_HEADER, ROOM_WORKSPACE_HEADER } from '../../src/routes/workspaceWs.js';
import { inMemoryProjectService } from '../../src/services/projectService.js';
import { MAX_RECORD_BYTES_PER_DAY, ROOM_RECORD_PATH } from '../../src/services/recordBudget.js';
import { createRoomNamespace, installWorkerSockets } from '../helpers/supabaseStub.js';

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
  /** What the room counts for the limits of a day, apart from the document. */
  let counters: Map<string, any>;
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
    counters = new Map();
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

  /** `accepted` are the sockets that stayed open while the room slept. */
  function createRoom(env: object = {}, accepted: WebSocket[] = []) {
    const room = new WorkspaceRoom(
      {
        id: { toString: () => 'fixture-room' },
        blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(),
        storage: {
          get: async (key: string | string[]) => {
            if (typeof key === 'string') return counters.get(key) ?? stored.get(key);
            expect(key.length).toBeLessThanOrEqual(128);
            return new Map(key.filter((k) => stored.has(k)).map((k) => [k, stored.get(k)]));
          },
          put: async (key: string, value: unknown) => {
            if (key !== 'recordBytes') return put(key, value);
            counters.set(key, value);
          },
          transaction,
          getAlarm: async () => null,
          setAlarm: async () => {},
        },
        acceptWebSocket: (socket: WebSocket) => accepted.push(socket),
        getWebSockets: () => accepted,
      } as unknown as DurableObjectState,
      env as never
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
    return { room, join, accepted };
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

  it('does not save again when a browser repeats what the room knows (BUG-080)', async () => {
    const { room, join } = createRoom();
    const editor = await join();
    const state = Y.encodeStateAsUpdate(documentOf(1000));
    await send(room, editor, state);
    put.mockClear();
    await send(room, editor, state);
    await send(room, await join(), state);
    expect(put).not.toHaveBeenCalled();
    expect(await afterRestart()).toHaveLength(textIn(state));
  });

  it('saves an edit that waits for an earlier one', async () => {
    const { room, join } = createRoom();
    const editor = await join();
    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on('update', (update: Uint8Array) => updates.push(update));
    doc.getText('a.ts').insert(0, 'first ');
    doc.getText('a.ts').insert(6, 'second');
    await send(room, editor, updates[1]);
    const restarted = createRoom();
    await send(restarted.room, await restarted.join(), updates[0]);
    expect(await afterRestart()).toBe('first second');
  });

  describe('filling a new file (BUG-066)', () => {
    const fill = (room: WorkspaceRoom, socket: Socket, text: string) =>
      room.webSocketMessage(
        socket as unknown as WebSocket,
        encodeRoomFill(['a.ts', text]).slice().buffer
      );
    const answers = (socket: Socket) =>
      socket.sent.map((frame) => decodeRoomFill(new Uint8Array(frame))).filter(Boolean);
    /** What a browser with these messages shows. */
    const shown = (socket: Socket) => {
      const doc = new Y.Doc();
      for (const frame of socket.sent) {
        const decoder = decoding.createDecoder(new Uint8Array(frame));
        if (decoding.readVarUint(decoder) !== 0) continue;
        syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, null);
      }
      return doc.getText('a.ts').toString();
    };

    it('inserts the text once if several people open the file together', async () => {
      const { room, join } = createRoom();
      const people = [await join(), await join(), await join()];
      await Promise.all(people.map((socket) => fill(room, socket, 'const a = 1;\n')));
      for (const socket of people) {
        expect(shown(socket)).toBe('const a = 1;\n');
        expect(answers(socket)).toEqual([['a.ts']]);
      }
      expect(await afterRestart()).toBe('const a = 1;\n');
    });

    it('announces it in the first message, which older pages can still read', async () => {
      const { join } = createRoom();
      const socket = await join();
      expect(socket.sent).toHaveLength(1);
      const decoder = decoding.createDecoder(new Uint8Array(socket.sent[0]));
      expect(decoding.readVarUint(decoder)).toBe(0);
      const kind = syncProtocol.readSyncMessage(
        decoder,
        encoding.createEncoder(),
        new Y.Doc(),
        null
      );
      expect(kind).toBe(syncProtocol.messageYjsSyncStep1);
      expect(decodeRoomFill(decoding.readTailAsUint8Array(decoder))).toEqual([]);
    });

    it('answers after the text, and never replaces a text', async () => {
      const { room, join } = createRoom();
      const first = await join();
      await fill(room, first, 'first');
      expect(decodeRoomFill(new Uint8Array(first.sent.at(-1)!))).toEqual(['a.ts']);
      await fill(room, await join(), 'second');
      expect(await afterRestart()).toBe('first');
    });

    it('refuses a viewer', async () => {
      const { room, join } = createRoom();
      const viewer = await join('viewer');
      await fill(room, viewer, 'not allowed');
      expect(viewer.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
      expect(answers(viewer)).toEqual([]);
      expect(await afterRestart()).toBe('');
    });
  });

  describe('limit of a day', () => {
    const insert = (doc: Y.Doc, text: string) => {
      const before = Y.encodeStateVector(doc);
      doc.getText('a.ts').insert(0, text);
      return Y.encodeStateAsUpdate(doc, before);
    };
    afterEach(() => vi.useRealTimers());

    /** The real object that counts for an owner, with rooms that ask it. */
    async function withOwner(used = 0) {
      const { binding, rooms } = createRoomNamespace(() => ({}));
      const ownerId = await inMemoryProjectService.getWorkspaceOwner(workspaceId);
      const take = async (rows: number, owner = ownerId) =>
        (
          await binding.get(binding.idFromName(`owner:${owner}`)).fetch(
            new Request('https://room' + OWNER_ROWS_PATH, {
              method: 'POST',
              body: JSON.stringify({ need: rows, wanted: rows }),
            })
          )
        ).json<OwnerRowsAnswer>();
      if (used) await take(used);
      const taken = () => (rooms.get(`owner:${ownerId}`)?.storage.get('ownerRows') as any)?.counted;
      return { env: { WORKSPACE_ROOM: binding }, take, taken };
    }

    it('gives all rooms of one owner one allowance, and other owners their own', async () => {
      const { take } = await withOwner(MAX_OWNER_ROWS_PER_DAY - 10);
      expect(await take(11)).toEqual({ granted: 0, used: MAX_OWNER_ROWS_PER_DAY });
      const both = await Promise.all([take(6), take(6)]);
      expect(both.map(({ granted }) => granted).sort()).toEqual([0, 6]);
      expect((await take(6, 'somebody else')).granted).toBe(6);
    });

    it('asks for few rows at first and for more while people keep typing', async () => {
      const { env, taken } = await withOwner();
      const doc = new Y.Doc();
      const { room, join } = createRoom(env);
      const editor = await join();
      await send(room, editor, insert(doc, 'x'));
      expect(taken()).toBe(5);
      for (let i = 0; i < 14; i++) await send(room, editor, insert(doc, 'x'));
      expect(taken()).toBe(15);
      await send(room, editor, insert(doc, 'x'));
      expect(taken()).toBe(35);
    });

    it('still saves when nobody can count', async () => {
      const broken = { get: () => ({ fetch: async () => new Response(null, { status: 500 }) }) };
      const { room, join } = createRoom({
        WORKSPACE_ROOM: { idFromName: String, ...broken },
      });
      const editor = await join();
      await send(room, editor, insert(new Y.Doc(), 'saved'));
      expect(textIn(stored.get('docState'))).toBe(5);
      expect(statuses(editor)).toEqual([]);
    });

    it('saves less often when the owner is very busy, and loses nothing', async () => {
      vi.useFakeTimers();
      const { env } = await withOwner(8_000);
      const doc = new Y.Doc();
      const { room, join } = createRoom(env);
      const editor = await join();
      await send(room, editor, insert(doc, 'first '));
      put.mockClear();
      const saves = () => put.mock.calls.filter(([key]) => key === 'docState').length;
      for (let i = 0; i < 40; i++) {
        void send(room, editor, insert(doc, `${i} `));
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(saves()).toBe(0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(saves()).toBe(1);
      expect(textIn(stored.get('docState'))).toBe(doc.getText('a.ts').length);
      expect(statuses(editor)).toEqual([]);
    });

    /** A room in the middle of its pause of 5 seconds, with everything saved so far. */
    async function pausedRoom() {
      vi.useFakeTimers();
      const { env } = await withOwner(8_000);
      const doc = new Y.Doc();
      const { room, join } = createRoom(env);
      const [editor, peer] = [await join(), await join()];
      await send(room, editor, insert(doc, 'saved '));
      const saved = () => {
        const state = new Y.Doc();
        Y.applyUpdate(state, stored.get('docState'));
        return state.getText('a.ts').toString();
      };
      expect(saved()).toBe('saved ');
      return { room, join, editor, peer, doc, saved };
    }
    const shownTo = (socket: Socket) => {
      const doc = new Y.Doc();
      for (const frame of socket.sent) {
        const decoder = decoding.createDecoder(new Uint8Array(frame));
        if (decoding.readVarUint(decoder) !== 0) continue;
        syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, null);
      }
      return doc.getText('a.ts').toString();
    };
    const leave = (room: WorkspaceRoom, socket: Socket) =>
      room.webSocketClose(socket as unknown as WebSocket, 1000, '', true);

    it('delivers edits, cursors and joining at once while saving is paused (BUG-093)', async () => {
      const { room, join, editor, peer, doc, saved } = await pausedRoom();
      for (let i = 0; i < 20; i++) {
        void send(room, editor, insert(doc, `${i} `));
        await vi.advanceTimersByTimeAsync(1);
        expect(shownTo(peer)).toBe(doc.getText('a.ts').toString());
      }
      const cursor = new Uint8Array([1, 1, 0]);
      const before = peer.sent.length;
      void room.webSocketMessage(editor as unknown as WebSocket, cursor.slice().buffer);
      await vi.advanceTimersByTimeAsync(1);
      expect(peer.sent.length).toBe(before + 1);
      const joining = join('viewer');
      await vi.advanceTimersByTimeAsync(1);
      await joining;

      // Nobody is told that this is saved, because it is not.
      expect(saved()).toBe('saved ');
      expect([editor, peer].flatMap(statuses)).toEqual([]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(saved()).toBe(doc.getText('a.ts').toString());
    });

    it('confirms a save only when everything sent before is really saved', async () => {
      const { room, editor, peer, doc, saved } = await pausedRoom();
      const ask = (socket: Socket) =>
        void room.webSocketMessage(
          socket as unknown as WebSocket,
          Uint8Array.of(ROOM_SAVE_STATUS_MESSAGE).buffer
        );
      ask(editor);
      await vi.advanceTimersByTimeAsync(1);
      expect(statuses(editor)).toEqual([[...SAVED, 0, 1]]);
      void send(room, editor, insert(doc, 'new '));
      ask(editor);
      await vi.advanceTimersByTimeAsync(4000);
      expect(statuses(editor)).toHaveLength(1);
      put.mockRejectedValueOnce(new Error('fixture storage failure'));
      await vi.advanceTimersByTimeAsync(1000);
      expect(statuses(editor).slice(1)).toEqual([NOT_SAVED, [...NOT_SAVED, 0, 1]]);
      expect(statuses(peer)).toEqual([NOT_SAVED]);

      // People who never stop typing do not keep the answer away.
      void send(room, editor, insert(doc, 'more '));
      ask(editor);
      for (let i = 0; i < 60; i++) {
        void send(room, peer, insert(doc, `${i} `));
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(statuses(editor)).toContainEqual([...SAVED, 0, 1]);
      expect(saved()).toContain('more ');
    });

    it('merges edits that two people make at the same moment during a pause', async () => {
      const { room, editor, peer, doc, saved } = await pausedRoom();
      const other = new Y.Doc();
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
      const [mine, theirs] = [insert(doc, 'mine '), insert(other, 'theirs ')];
      void send(room, editor, mine);
      void send(room, peer, theirs);
      void send(room, peer, theirs); // Sent twice, as after a reconnection.
      await vi.advanceTimersByTimeAsync(5000);
      Y.applyUpdate(doc, theirs);
      expect(saved()).toBe(doc.getText('a.ts').toString());
      expect(saved().match(/mine|theirs/g)).toHaveLength(2);
    });

    it('saves at once when the last person leaves during a pause', async () => {
      const { room, editor, peer, doc, saved } = await pausedRoom();
      void send(room, editor, insert(doc, 'last '));
      await vi.advanceTimersByTimeAsync(1);
      await leave(room, editor);
      expect(saved()).toBe('saved ');
      await leave(room, peer);
      expect(saved()).toBe('last saved ');
    });

    it('saves an edit that was still being checked when the last person left', async () => {
      const { room, editor, peer, doc, saved } = await pausedRoom();
      await leave(room, peer);
      void send(room, editor, insert(doc, 'last '));
      await leave(room, editor);
      await vi.advanceTimersByTimeAsync(1);
      expect(saved()).toBe('last saved ');
    });

    it('refuses a removed member during a pause, and keeps what was allowed before', async () => {
      const { room, editor, peer, doc, saved } = await pausedRoom();
      void send(room, editor, insert(doc, 'allowed '));
      await vi.advanceTimersByTimeAsync(1);
      vi.spyOn(inMemoryProjectService, 'getWorkspaceRoles').mockResolvedValue(new Map());
      void send(room, editor, insert(doc, 'refused '));
      await vi.advanceTimersByTimeAsync(1);
      expect(editor.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
      expect(shownTo(peer)).toBe('allowed saved ');
      // Both were removed, so nobody is left who could send the text again.
      expect(peer.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
      expect(saved()).toBe('allowed saved ');
    });

    it('gets the text back from an open browser if it restarts during a pause', async () => {
      const { room, editor, doc, saved } = await pausedRoom();
      void send(room, editor, insert(doc, 'delivered '));
      await vi.advanceTimersByTimeAsync(1);
      expect(saved()).toBe('saved ');
      // The room is gone without a chance to save. The browser connects again and answers.
      const restarted = createRoom();
      const again = await restarted.join();
      const hello = decoding.createDecoder(new Uint8Array(again.sent[0]));
      decoding.readVarUint(hello);
      const answer = encoding.createEncoder();
      encoding.writeVarUint(answer, 0);
      syncProtocol.readSyncMessage(hello, answer, doc, null);
      await restarted.room.webSocketMessage(
        again as unknown as WebSocket,
        encoding.toUint8Array(answer).slice().buffer
      );
      expect(saved()).toBe('delivered saved ');
    });

    it('still waits for a slow database during a pause', async () => {
      vi.useFakeTimers();
      const { env } = await withOwner(8_000);
      const doc = new Y.Doc();
      const { room, join } = createRoom(env);
      const editor = await join();
      await send(room, editor, insert(doc, 'one '));
      const waited = send(room, editor, insert(doc, 'two '));
      const read = inMemoryProjectService.getWorkspaceRoles.bind(inMemoryProjectService);
      vi.spyOn(inMemoryProjectService, 'getWorkspaceRoles').mockImplementation(async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return read(...args);
      });
      await vi.advanceTimersByTimeAsync(7000);
      await waited;
      expect(editor.closed).toBeUndefined();
      expect(textIn(stored.get('docState'))).toBe('two one '.length);
    });

    it('warns near the limit, says when it is reached, and saves again on the next day', async () => {
      vi.useFakeTimers();
      vi.setSystemTime('2026-12-27T23:58:00Z');
      const { env, take } = await withOwner(NEAR_LIMIT_ROWS);
      const doc = new Y.Doc();
      const { room, join } = createRoom(env);
      const editor = await join();
      await send(room, editor, insert(doc, 'near '));
      const NEAR = [ROOM_SAVE_STATUS_MESSAGE, 1, 1];
      const REACHED = [ROOM_SAVE_STATUS_MESSAGE, 0, 2];
      expect(statuses(editor)).toEqual([NEAR]);
      const joining = join();
      await vi.advanceTimersByTimeAsync(6000);
      expect(statuses(await joining)).toEqual([NEAR]);

      // The other rooms of the owner use up the rest.
      await take(MAX_OWNER_ROWS_PER_DAY - NEAR_LIMIT_ROWS - 5);
      for (let i = 0; i < 5; i++) {
        void send(room, editor, insert(doc, `${i}`));
        await vi.advanceTimersByTimeAsync(6000);
      }
      expect(statuses(editor)).toEqual([NEAR, REACHED]);
      expect(textIn(stored.get('docState'))).toBe('3210near '.length);

      // Nobody types, and the regular check saves what is left.
      await vi.advanceTimersByTimeAsync(120_000);
      void room.alarm();
      await vi.advanceTimersByTimeAsync(6000);
      expect(statuses(editor)).toEqual([NEAR, REACHED, SAVED]);
      expect(textIn(stored.get('docState'))).toBe('43210near '.length);
    });

    it('counts records of the agent and refuses them at their own limit', async () => {
      const { room } = createRoom();
      const add = (bytes: number) =>
        room.fetch(
          new Request('https://room' + ROOM_RECORD_PATH, {
            method: 'POST',
            body: JSON.stringify({ bytes }),
          })
        );
      expect((await add(MAX_RECORD_BYTES_PER_DAY - 1000)).status).toBe(204);
      expect((await add(1001)).status).toBe(429);
      expect((await add(1000)).status).toBe(204);
    });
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

  it('asks the browsers for the text that it could not save before it slept', async () => {
    const first = createRoom();
    const editor = await first.join();
    const doc = documentOf(100);
    put.mockRejectedValueOnce(new Error('fixture storage failure'));
    await send(first.room, editor, Y.encodeStateAsUpdate(doc));
    expect(statuses(editor)).toEqual([NOT_SAVED]);

    // The room wakes up with the same open socket, and without the text.
    const before = editor.sent.length;
    const woken = createRoom({}, first.accepted);
    await vi.waitFor(() => expect(editor.sent.length).toBe(before + 1));
    const question = decoding.createDecoder(new Uint8Array(editor.sent.at(-1)!));
    decoding.readVarUint(question);
    const answer = encoding.createEncoder();
    encoding.writeVarUint(answer, 0);
    syncProtocol.readSyncMessage(question, answer, doc, null);
    await woken.room.webSocketMessage(
      editor as unknown as WebSocket,
      encoding.toUint8Array(answer).slice().buffer
    );
    expect(textIn(stored.get('docState'))).toBe(doc.getText('a.ts').length);
    expect(statuses(editor)).toEqual([NOT_SAVED, SAVED]);

    // Afterwards, waking up asks nobody.
    const quiet = editor.sent.length;
    createRoom({}, first.accepted);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(editor.sent.length).toBe(quiet);
  });

  it('ignores a save status sent by a client', async () => {
    const { room, join } = createRoom();
    const [editor, peer] = [await join(), await join()];
    await room.webSocketMessage(editor as unknown as WebSocket, new Uint8Array(NOT_SAVED).buffer);
    expect(statuses(peer)).toEqual([]);
  });
});
