import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import { ROOM_ACCESS_DENIED_CLOSE } from '@co-vibe/protocol';
import app from '../../src/index.js';
import {
  OTHER_WORKSPACE_ID,
  USER_SECRET,
  WORKSPACE_ID,
  createRoomNamespace,
  installSupabaseStub,
  installWorkerSockets,
  stubEnv,
} from '../helpers/supabaseStub.js';

const FILE = 'src/a.ts';
const RETRY = 1013;
const settle = () => vi.advanceTimersByTimeAsync(0);

/**
 * The real upgrade route, room and Supabase client run here. Only HTTP to the database, the
 * socket pair and Durable Object storage are replaced. Roles change in the stub's tables, the
 * way a direct SQL update would, and nothing notifies the room.
 */
describe('Active collaboration authorization (BUG-026)', () => {
  let db: ReturnType<typeof installSupabaseStub>;
  let sockets: ReturnType<typeof installWorkerSockets>;
  let env: ReturnType<typeof stubEnv>;
  let namespace: ReturnType<typeof createRoomNamespace>;

  beforeEach(() => {
    // Workers verify tokens with real crypto, so only the clock and timers are controlled.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    db = installSupabaseStub();
    sockets = installWorkerSockets();
    namespace = createRoomNamespace(() => env);
    env = stubEnv({ WORKSPACE_ROOM: namespace.binding });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  type Socket = (typeof sockets)[number];
  const upgrade = async (user: string, id = WORKSPACE_ID) => {
    const token = await sign(
      { sub: user, exp: Math.floor(Date.now() / 1000) + 3600 },
      USER_SECRET,
      'HS256'
    );
    return app.request(
      `/api/v1/workspaces/${id}/room?token=${token}`,
      { headers: { Upgrade: 'websocket' } },
      env
    );
  };
  const roomOf = (id = WORKSPACE_ID) => namespace.rooms.get(id)!;

  function client(socket: Socket, id = WORKSPACE_ID, doc = new Y.Doc()) {
    const send = (frame: Uint8Array) =>
      roomOf(id).room.webSocketMessage(socket as unknown as WebSocket, frame.slice().buffer);
    const sync = (write: (encoder: encoding.Encoder) => void) => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      write(encoder);
      return send(encoding.toUint8Array(encoder));
    };
    return {
      socket,
      doc,
      /** Edits the local copy and sends the full state, as the hosted release test does. */
      write(text: string) {
        doc.getText(FILE).insert(0, text + '\n');
        return sync((e) => syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(doc)));
      },
      sendUpdate: (update: Uint8Array) => sync((e) => syncProtocol.writeUpdate(e, update)),
      reply: () => sync((e) => syncProtocol.writeSyncStep2(e, doc)),
      requestDocument: () => sync((e) => syncProtocol.writeSyncStep1(e, new Y.Doc())),
      presence: (...bytes: number[]) => send(new Uint8Array([1, ...bytes])),
      /** Everything this socket has received, applied to an empty document. */
      received() {
        const copy = new Y.Doc();
        for (const frame of socket.sent) {
          const decoder = decoding.createDecoder(new Uint8Array(frame));
          if (decoding.readVarUint(decoder) !== 0) continue;
          syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), copy, null);
        }
        return copy.getText(FILE).toString();
      },
      presenceFrames: () =>
        socket.sent.map((f) => Array.from(new Uint8Array(f))).filter(([type]) => type === 1),
    };
  }
  const join = async (user: string, id = WORKSPACE_ID) => {
    const res = await upgrade(user, id);
    expect(res.status).toBe(101);
    return client(sockets[sockets.length - 1], id);
  };
  const saved = (id = WORKSPACE_ID) => {
    const doc = new Y.Doc();
    const state = roomOf(id).storage.get('docState') as Uint8Array | undefined;
    if (state) Y.applyUpdate(doc, state);
    return doc.getText(FILE).toString();
  };
  /** Holds one room query at a chosen side of its snapshot until released. */
  function hold(side: 'beforeSnapshot' | 'afterSnapshot', query = db.roomQueries.length + 1) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    db[side] = (current) => (current === query ? released : undefined);
    return release;
  }

  describe('writes', () => {
    it('rejects a downgraded editor, closes the socket and stores nothing', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      await editor.write('ALLOWED');
      expect(owner.received()).toContain('ALLOWED');
      const before = roomOf().storage.get('docState');

      db.roles.editor = 'viewer';
      await editor.write('STALE');
      expect(owner.received()).not.toContain('STALE');
      expect(roomOf().storage.get('docState')).toBe(before);
      expect(editor.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);

      // The rejected edit is not waiting in memory for the next save either.
      await owner.write('LATER');
      expect(saved()).toContain('LATER');
      expect(saved()).not.toContain('STALE');
    });

    it('rejects a removed member and keeps rejecting after a restart', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      await owner.write('KEPT');
      delete db.roles.editor;
      await editor.write('REMOVED');
      expect(editor.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);

      namespace.restart(WORKSPACE_ID);
      const reader = await join('owner');
      await reader.requestDocument();
      expect(reader.received()).toContain('KEPT');
      expect(reader.received()).not.toContain('REMOVED');
    });

    it('denies everyone once the workspace itself is gone', async () => {
      const owner = await join('owner');
      db.roles = {};
      await owner.write('ORPHAN');
      expect(saved()).toBe('');
      expect(owner.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
    });

    it('accepts a promoted viewer on the open socket', async () => {
      const [owner, viewer] = [await join('owner'), await join('viewer')];
      db.roles.viewer = 'editor';
      await viewer.write('PROMOTED');
      expect(owner.received()).toContain('PROMOTED');
      expect(saved()).toContain('PROMOTED');
    });

    it('drops a viewer handshake reply without closing, and closes on an edit', async () => {
      const [owner, viewer] = [await join('owner'), await join('viewer')];
      viewer.doc.getText(FILE).insert(0, 'SMUGGLED');
      await viewer.reply();
      expect(viewer.socket.closed).toBeUndefined();
      expect(owner.received()).toBe('');
      expect(saved()).toBe('');
      await viewer.write('EDIT');
      expect(viewer.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
      expect(owner.received()).toBe('');
    });

    it('treats an unknown role as no access', async () => {
      const editor = await join('editor');
      db.roles.editor = 'superuser';
      await editor.write('UNKNOWN');
      expect(saved()).toBe('');
      expect(editor.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
    });

    it('delivers an update without waiting for the save, and only after the check (BUG-093)', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const { storage } = roomOf();
      const set = storage.set.bind(storage);
      let receivedAtSave: string | undefined;
      storage.set = (key, value) => {
        receivedAtSave = owner.received();
        return set(key, value);
      };
      await editor.write('ORDERED');
      expect(receivedAtSave).toContain('ORDERED');
      expect(saved()).toContain('ORDERED');

      db.roles.editor = 'viewer';
      await editor.write('REFUSED');
      expect(owner.received()).not.toContain('REFUSED');
      expect(saved()).not.toContain('REFUSED');
    });

    it('keeps an edit whose author closed the tab while it was being checked', async () => {
      const editor = await join('editor');
      const release = hold('beforeSnapshot');
      const pending = editor.write('LAST_KEYSTROKE');
      roomOf().accepted.delete(editor.socket as unknown as WebSocket);
      release();
      await pending;
      expect(saved()).toContain('LAST_KEYSTROKE');
    });

    it('does not store or relay a malformed update', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const frames = owner.socket.sent.length;
      await editor.sendUpdate(new Uint8Array([255, 255, 255, 1]));
      expect(owner.socket.sent).toHaveLength(frames);
      await editor.write('STILL_WORKS');
      expect(owner.received()).toContain('STILL_WORKS');
    });
  });

  describe('reads', () => {
    it('stops updates to a removed member and closes the socket', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const frames = editor.socket.sent.length;
      delete db.roles.editor;
      await owner.write('PRIVATE');
      expect(editor.socket.sent).toHaveLength(frames);
      expect(editor.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
      expect(saved()).toContain('PRIVATE');
    });

    it('checks each full-document request', async () => {
      const [owner, viewer] = [await join('owner'), await join('viewer')];
      await owner.write('CONTENT');
      await viewer.requestDocument();
      expect(viewer.received()).toContain('CONTENT');
      const frames = viewer.socket.sent.length;
      delete db.roles.viewer;
      await viewer.requestDocument();
      expect(viewer.socket.sent).toHaveLength(frames);
      expect(viewer.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
    });

    it('checks the current role on reconnect', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      await owner.write('CONTENT');
      delete db.roles.editor;
      await editor.write('X');
      expect((await upgrade('editor')).status).toBe(403);

      db.roles.editor = 'viewer';
      const again = await join('editor');
      await again.requestDocument();
      expect(again.received()).toContain('CONTENT');
      await again.write('Y');
      expect(saved()).not.toContain('Y');
    });

    it('rechecks in the room when access ends between the route check and the join', async () => {
      await join('owner');
      const release = hold('beforeSnapshot');
      const pending = upgrade('editor');
      await vi.waitFor(() => expect(db.roomQueries).toHaveLength(2));
      delete db.roles.editor;
      release();
      expect((await pending).status).toBe(403);
      expect(sockets).toHaveLength(1);
    });

    it('closes an idle removed member at the next sweep without any traffic', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const { alarm, room } = roomOf();
      expect(alarm.at).toBe(Date.now() + 30_000);
      delete db.roles.editor;
      alarm.at = null;
      await room.alarm();
      expect(editor.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
      expect(owner.socket.closed).toBeUndefined();
      expect(alarm.at).not.toBeNull();

      roomOf().accepted.clear();
      alarm.at = null;
      await room.alarm();
      expect(alarm.at).toBeNull();
    });

    it('authorizes from the stored identity after the room wakes from hibernation', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      roomOf().wake();
      await editor.write('AWAKE');
      expect(owner.received()).toContain('AWAKE');
      roomOf().wake();
      db.roles.editor = 'viewer';
      await editor.write('STALE');
      expect(owner.received()).not.toContain('STALE');
    });
  });

  describe('linearization point', () => {
    it('never lets a write inherit a check that began before it arrived', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const start = db.roomQueries.length;
      // The first check has already read "editor" when the downgrade and second write happen.
      const release = hold('afterSnapshot');
      const first = editor.write('BEFORE');
      await vi.waitFor(() => expect(db.roomQueries).toHaveLength(start + 1));
      await settle();
      db.roles.editor = 'viewer';
      const second = editor.write('AFTER');
      await settle();
      expect(db.roomQueries).toHaveLength(start + 1);
      expect(saved()).toBe('');

      release();
      await Promise.all([first, second]);
      expect(db.roomQueries).toHaveLength(start + 2);
      expect(owner.received()).toContain('BEFORE');
      expect(owner.received()).not.toContain('AFTER');
      expect(saved()).not.toContain('AFTER');
    });

    it('denies a write when the change commits before its snapshot', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const release = hold('beforeSnapshot');
      const pending = editor.write('RACE');
      await settle();
      db.roles.editor = 'viewer';
      release();
      await pending;
      expect(owner.received()).toBe('');
      expect(saved()).toBe('');
    });

    it('accepts a queued write after a promotion, using the later check', async () => {
      const [owner, viewer] = [await join('owner'), await join('viewer')];
      const release = hold('afterSnapshot');
      const first = owner.write('A');
      await settle();
      db.roles.viewer = 'editor';
      const second = viewer.write('B');
      release();
      await Promise.all([first, second]);
      expect(viewer.socket.closed).toBeUndefined();
      expect(saved()).toContain('B');
    });

    it('does not apply later frames from a socket it has closed, even after a promotion', async () => {
      const editor = await join('editor');
      db.roles.editor = 'viewer';
      const release = hold('afterSnapshot');
      const first = editor.write('ONE');
      await settle();
      db.roles.editor = 'editor';
      const second = editor.write('TWO');
      release();
      await Promise.all([first, second]);
      expect(saved()).toBe('');
    });

    it('uses one check for all writes that are already waiting', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const start = db.roomQueries.length;
      const release = hold('afterSnapshot');
      const writes = [editor.write('W0')];
      await settle();
      for (let i = 1; i <= 20; i++) writes.push((i % 2 ? owner : editor).write('W' + i));
      release();
      await Promise.all(writes);
      expect(db.roomQueries).toHaveLength(start + 2);
      for (let i = 0; i <= 20; i++) expect(saved()).toContain('W' + i + '\n');
      expect([...new Set(db.roomQueries[start + 1])].sort()).toEqual(['editor', 'owner']);
    });
  });

  describe('unavailable database', () => {
    it.each(['http-500', 'network', 'hang'] as const)(
      'holds writes, then closes for retry on %s, without revoking anyone',
      async (failure) => {
        const [owner, editor] = [await join('owner'), await join('editor')];
        if (failure === 'hang') db.beforeSnapshot = () => new Promise(() => {});
        else db.failing.set('project_members', failure);
        const pending = editor.write('HELD');
        await vi.advanceTimersByTimeAsync(3000);
        expect(editor.socket.closed).toBeUndefined();
        await vi.advanceTimersByTimeAsync(3500);
        await pending;
        expect(editor.socket.closed?.code).toBe(RETRY);
        expect(owner.socket.closed).toBeUndefined();
        expect(owner.received()).toBe('');
        expect(saved()).toBe('');

        db.beforeSnapshot = undefined;
        db.failing.clear();
        const again = client((await join('editor')).socket, WORKSPACE_ID, editor.doc);
        await again.reply();
        expect(owner.received()).toContain('HELD');
        expect(saved()).toContain('HELD');
      }
    );

    it('recovers inside the holding period without closing anything', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      db.failing.set('project_members', 'http-500');
      const pending = editor.write('BRIEF');
      await vi.advanceTimersByTimeAsync(1000);
      db.failing.clear();
      await vi.advanceTimersByTimeAsync(1500);
      await pending;
      expect(editor.socket.closed).toBeUndefined();
      expect(owner.received()).toContain('BRIEF');
    });

    it('sends no document and applies the removal once the database answers', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      await owner.write('CONTENT');
      const frames = editor.socket.sent.length;
      delete db.roles.editor;
      db.failing.set('project_members', 'network');
      const pending = [editor.requestDocument(), roomOf().room.alarm()];
      await vi.advanceTimersByTimeAsync(7000);
      await Promise.all(pending);
      expect(editor.socket.sent).toHaveLength(frames);
      expect(editor.socket.closed?.code).toBe(RETRY);
      expect(owner.socket.closed).toBeUndefined();
      db.failing.clear();
      expect((await upgrade('editor')).status).toBe(403);
    });

    it('answers a join with 503 when only the room check fails', async () => {
      await join('owner');
      db.beforeSnapshot = () => new Promise(() => {});
      const pending = upgrade('editor');
      await vi.waitFor(() => expect(db.roomQueries).toHaveLength(2));
      await vi.advanceTimersByTimeAsync(7000);
      expect((await pending).status).toBe(503);
      expect(sockets).toHaveLength(1);
    });

    it('bounds what a client can queue while waiting', async () => {
      const editor = await join('editor');
      const release = hold('beforeSnapshot');
      const frames = Array.from({ length: 5 }, () =>
        editor.sendUpdate(new Uint8Array(4 * 1024 * 1024))
      );
      expect(editor.socket.closed?.code).toBe(RETRY);
      release();
      await Promise.all(frames);
      expect(saved()).toBe('');
    });
  });

  describe('presence', () => {
    it('also answers its sender, so a person who is alone stays connected (BUG-054)', async () => {
      const viewer = await join('viewer');
      await viewer.presence(3);
      expect(viewer.presenceFrames()).toEqual([[1, 3]]);

      // Not after a removal, whether an earlier or a new check has seen it.
      delete db.roles.viewer;
      await vi.advanceTimersByTimeAsync(5001);
      await viewer.presence(4);
      expect(viewer.presenceFrames()).toEqual([[1, 3]]);
      expect(viewer.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
    });

    it('reuses a check for at most five seconds and never for documents', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const start = db.roomQueries.length;
      await editor.presence(7);
      expect(owner.presenceFrames()).toEqual([[1, 7]]);
      expect(db.roomQueries).toHaveLength(start);

      await owner.requestDocument();
      expect(db.roomQueries).toHaveLength(start + 1);

      delete db.roles.editor;
      await vi.advanceTimersByTimeAsync(5001);
      await editor.presence(8);
      expect(db.roomQueries).toHaveLength(start + 2);
      expect(owner.presenceFrames()).toEqual([[1, 7]]);
      expect(editor.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
    });

    it('stops at once when a document check has already seen the removal', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      delete db.roles.editor;
      await owner.write('X');
      await editor.presence(9);
      expect(owner.presenceFrames()).toEqual([]);
      await owner.presence(5);
      expect(editor.presenceFrames()).toEqual([]);
    });

    it('is skipped, not closed, during an outage', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      await vi.advanceTimersByTimeAsync(5001);
      db.failing.set('project_members', 'http-500');
      const pending = editor.presence(7);
      await vi.advanceTimersByTimeAsync(7000);
      await pending;
      expect(owner.presenceFrames()).toEqual([]);
      expect(editor.socket.closed).toBeUndefined();
    });
  });

  it('keeps workspaces isolated in content, roles and queries', async () => {
    db.otherRoles = { editor: 'viewer', stranger: 'owner' };
    const [owner, editor] = [await join('owner'), await join('editor')];
    const [stranger, guest] = [
      await join('stranger', OTHER_WORKSPACE_ID),
      await join('editor', OTHER_WORKSPACE_ID),
    ];
    expect((await upgrade('stranger')).status).toBe(403);
    expect((await upgrade('owner', OTHER_WORKSPACE_ID)).status).toBe(403);
    await editor.write('FIRST');
    await stranger.write('SECOND');
    // The same account is an editor in one workspace and a viewer in the other.
    await guest.write('CROSS');
    expect(saved()).toBe('FIRST\n');
    expect(saved(OTHER_WORKSPACE_ID)).toBe('SECOND\n');
    expect(owner.received()).toBe('FIRST\n');
    expect(guest.received()).toBe('SECOND\n');
    expect(editor.socket.closed).toBeUndefined();
    expect(guest.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
  });

  it('ignores identity headers supplied by the client', async () => {
    const token = await sign(
      { sub: 'viewer', exp: Math.floor(Date.now() / 1000) + 3600 },
      USER_SECRET,
      'HS256'
    );
    const res = await app.request(
      `/api/v1/workspaces/${WORKSPACE_ID}/room?token=${token}`,
      {
        headers: {
          Upgrade: 'websocket',
          'X-Co-Vibe-User-Id': 'owner',
          'X-Co-Vibe-Workspace-Id': OTHER_WORKSPACE_ID,
          'X-Co-Vibe-Workspace-Role': 'owner',
        },
      },
      env
    );
    expect(res.status).toBe(101);
    const forged = client(sockets[0]);
    await forged.write('FORGED');
    expect(saved()).toBe('');
    expect(db.roomQueries.flat()).not.toContain('owner');
  });

  describe('a client that closes its connection (BUG-038)', () => {
    // The engine reports the socket as closing at this moment, no longer as open.
    const leave = (socket: Socket, code: number, reason = '') => {
      (socket as unknown as { readyState: number }).readyState = 2;
      roomOf().room.webSocketClose(socket as unknown as WebSocket, code, reason, true);
    };

    it.each([
      [1000, 'done', 1000, 'done'],
      [1001, '', 1001, ''],
      [4001, 'moved', 4001, 'moved'],
      // Reported if the client named no code or was lost. These must not be sent.
      [1005, '', 1000, ''],
      [1006, 'lost', 1000, ''],
      [1015, '', 1000, ''],
    ])('answers %i %s with %i %s', async (code, reason, answer, text) => {
      const { socket } = await join('editor');
      leave(socket, code, reason);
      expect(socket.closed).toEqual({ code: answer, reason: text });
    });

    it('still saves and shares an edit that waits for its check', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const release = hold('beforeSnapshot');
      const written = editor.write('LAST WORDS');
      leave(editor.socket, 1000);
      release();
      await written;
      expect(owner.received()).toContain('LAST WORDS');
      expect(saved()).toContain('LAST WORDS');
    });

    it('does not save such an edit without access', async () => {
      const [owner, editor] = [await join('owner'), await join('editor')];
      const release = hold('beforeSnapshot');
      const written = editor.write('LAST WORDS');
      leave(editor.socket, 1000);
      db.roles.editor = 'viewer';
      release();
      await written;
      expect(owner.received()).not.toContain('LAST WORDS');
      expect(saved()).not.toContain('LAST WORDS');
    });
  });

  describe('several tabs and people', () => {
    it('ends every tab of a removed member after one check', async () => {
      const [owner, first, second] = [
        await join('owner'),
        await join('editor'),
        await join('editor'),
      ];
      const frames = second.socket.sent.length;
      delete db.roles.editor;
      await first.write('ONE_TAB');
      // The other tab sent nothing. The same check covers it.
      expect(first.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
      expect(second.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
      await owner.write('PRIVATE');
      expect(second.socket.sent).toHaveLength(frames);
      expect(saved()).toBe('PRIVATE\n');
      expect((await upgrade('editor')).status).toBe(403);
    });

    it('judges each author in a shared batch by their own role', async () => {
      const [owner, editor, viewer] = [
        await join('owner'),
        await join('editor'),
        await join('viewer'),
      ];
      const release = hold('afterSnapshot');
      const first = owner.write('FIRST');
      await settle();
      // These wait together. Both roles are swapped before their check starts.
      const waiting = [viewer.write('NOW_EDITOR'), editor.write('NOW_VIEWER')];
      Object.assign(db.roles, { viewer: 'editor', editor: 'viewer' });
      release();
      await Promise.all([first, ...waiting]);
      expect(saved()).toContain('NOW_EDITOR');
      expect(saved()).not.toContain('NOW_VIEWER');
      expect(owner.received()).not.toContain('NOW_VIEWER');
      expect(viewer.socket.closed).toBeUndefined();
      expect(editor.socket.closed?.code).toBe(ROOM_ACCESS_DENIED_CLOSE);
    });
  });
});
