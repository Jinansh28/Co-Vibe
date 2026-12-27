import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { sign } from 'hono/jwt';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import app from '../../src/index.js';
import { WorkspaceRoom } from '../../src/durable-objects/WorkspaceRoom.js';
import { inMemoryProjectService } from '../../src/services/projectService.js';
import { ROOM_USER_HEADER, ROOM_WORKSPACE_HEADER } from '../../src/routes/workspaceWs.js';

const SECRET = 'dev-secret-key-change-in-prod';

/** Seeded for every test. Account IDs match the role each account holds. */
let workspaceId: string;
const identity = (userId: string) => ({ userId, workspaceId });
const roomHeaders = (userId: string) => ({
  Upgrade: 'websocket',
  [ROOM_USER_HEADER]: userId,
  [ROOM_WORKSPACE_HEADER]: workspaceId,
});

beforeEach(async () => {
  inMemoryProjectService.reset();
  const { project } = await inMemoryProjectService.createProject('owner', 'owner@co-vibe.dev', {
    name: 'DO Test Project',
  });
  for (const role of ['editor', 'viewer'] as const)
    await inMemoryProjectService.addMember(project.id, role, `${role}@co-vibe.dev`, role);
  const created = await inMemoryProjectService.createWorkspace(project.id, 'owner', {
    name: 'DO Test Workspace',
  });
  if (created.status !== 'ok') throw new Error('Failed to seed workspace');
  workspaceId = created.workspace.id;
});

interface MockWebSocket {
  readyState: number;
  sent: ArrayBuffer[];
  send: (msg: ArrayBuffer | Uint8Array | string) => void;
  close: (code?: number, reason?: string) => void;
  serializeAttachment: (value: unknown) => void;
  deserializeAttachment: () => unknown;
}

function createMockWebSocket(readyState = 1, userId?: string): MockWebSocket {
  let attachment: unknown = userId && identity(userId);
  const socket: MockWebSocket = {
    readyState,
    sent: [],
    send(msg) {
      if (typeof msg === 'string') return;
      const bytes = msg instanceof Uint8Array ? msg : new Uint8Array(msg);
      socket.sent.push(bytes.slice().buffer);
    },
    close() {
      socket.readyState = 3;
    },
    serializeAttachment(value) {
      attachment = value;
    },
    deserializeAttachment: () => attachment,
  };
  return socket;
}

function createHibernatableMockCtx(initialStorage?: Map<string, unknown>) {
  const storageMap = initialStorage ?? new Map<string, unknown>();
  const sockets = new Set<MockWebSocket>();

  const ctx = {
    blockConcurrencyWhile: async (cb: () => Promise<void>) => {
      await cb();
    },
    storage: {
      get: async <T>(key: string): Promise<T | undefined> => storageMap.get(key) as T | undefined,
      put: async (key: string, val: unknown) => {
        storageMap.set(key, val);
      },
      getAlarm: async () => null,
      setAlarm: async () => {},
    },
    acceptWebSocket: (ws: MockWebSocket) => {
      sockets.add(ws);
    },
    getWebSockets: () => Array.from(sockets),
  };

  return { ctx, storageMap, sockets };
}

function encodeYjsUpdate(doc: Y.Doc, update: Uint8Array): ArrayBuffer {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0); // messageSync
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder).slice().buffer;
}

function applySyncPayloadToDoc(doc: Y.Doc, payload: ArrayBuffer): Uint8Array | null {
  const decoder = decoding.createDecoder(new Uint8Array(payload));
  const msgType = decoding.readVarUint(decoder);
  if (msgType !== 0) return null;
  const replyEncoder = encoding.createEncoder();
  encoding.writeVarUint(replyEncoder, 0);
  syncProtocol.readSyncMessage(decoder, replyEncoder, doc, null);
  return encoding.length(replyEncoder) > 1 ? encoding.toUint8Array(replyEncoder) : null;
}

describe('WorkspaceRoom Route (/api/v1/workspaces/:id/room)', () => {
  it('returns 401 when no token is provided', async () => {
    const res = await app.request(`/api/v1/workspaces/${workspaceId}/room`);
    expect(res.status).toBe(401);
  });

  it('returns 426 when Upgrade header is missing (token provided via query param)', async () => {
    const token = await sign({ sub: 'owner' }, SECRET, 'HS256');
    const res = await app.request(`/api/v1/workspaces/${workspaceId}/room?token=${token}`);
    expect(res.status).toBe(426);
    expect(await res.text()).toBe('Expected Upgrade: websocket');
  });

  it('returns 500 when Durable Object is not bound (token provided via query param)', async () => {
    const token = await sign({ sub: 'owner' }, SECRET, 'HS256');
    const res = await app.request(`/api/v1/workspaces/${workspaceId}/room?token=${token}`, {
      headers: {
        Upgrade: 'websocket',
      },
    });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('Durable Object not bound');
  });
});

describe('WorkspaceRoom Durable Object (CF-02 Hibernation & Persistence)', () => {
  const originalWebSocketPair = (globalThis as Record<string, unknown>).WebSocketPair;
  const OriginalResponse = globalThis.Response;

  afterEach(() => {
    if (originalWebSocketPair === undefined) {
      delete (globalThis as Record<string, unknown>).WebSocketPair;
    } else {
      (globalThis as Record<string, unknown>).WebSocketPair = originalWebSocketPair;
    }
    globalThis.Response = OriginalResponse;
    vi.restoreAllMocks();
  });

  function installWorkersWebSocketGlobals(onPair: (pair: [MockWebSocket, MockWebSocket]) => void) {
    (globalThis as Record<string, unknown>).WebSocketPair = class {
      0: MockWebSocket;
      1: MockWebSocket;
      constructor() {
        const client = createMockWebSocket(1);
        const server = createMockWebSocket(1);
        onPair([client, server]);
        this[0] = client;
        this[1] = server;
      }
    };
    globalThis.Response = class extends OriginalResponse {
      readonly webSocket: WebSocket | null;
      constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: WebSocket | null }) {
        if (init?.status === 101) {
          super(body, { ...init, status: 200 });
          Object.defineProperty(this, 'status', { value: 101 });
          this.webSocket = init.webSocket ?? null;
        } else {
          super(body, init);
          this.webSocket = null;
        }
      }
    } as typeof Response;
  }

  it('initializes and blocks concurrency until state is loaded', () => {
    let blockConcurrencyCalled = false;
    const ctx = {
      blockConcurrencyWhile: (cb: () => Promise<void>) => {
        blockConcurrencyCalled = true;
        return cb();
      },
      storage: {
        get: async () => null,
      },
      acceptWebSocket: () => {},
      getWebSockets: () => [],
    } as unknown as DurableObjectState;

    new WorkspaceRoom(ctx, {});
    expect(blockConcurrencyCalled).toBe(true);
  });

  it('broadcasts updates across hibernated WebSockets after DO wake without in-memory session state', async () => {
    const storageMap = new Map<string, unknown>();
    const ws1 = createMockWebSocket(1, 'editor');
    const ws2 = createMockWebSocket(1, 'viewer');
    const closedWs = createMockWebSocket(3, 'viewer');
    const sockets = new Set<MockWebSocket>([ws1, ws2, closedWs]);

    // Simulate a freshly re-instantiated DO waking from hibernation with sockets still attached via getWebSockets()
    const wakeCtx = {
      blockConcurrencyWhile: async (cb: () => Promise<void>) => {
        await cb();
      },
      storage: {
        get: async (key: string) => storageMap.get(key),
        put: async (key: string, val: unknown) => {
          storageMap.set(key, val);
        },
      },
      acceptWebSocket: (ws: MockWebSocket) => sockets.add(ws),
      getWebSockets: () => Array.from(sockets),
    } as unknown as DurableObjectState;

    const wokenRoom = new WorkspaceRoom(wakeCtx, {});

    const clientDoc = new Y.Doc();
    let capturedUpdate!: Uint8Array;
    clientDoc.on('update', (u: Uint8Array) => {
      capturedUpdate = u;
    });
    clientDoc.getText('src/App.tsx').insert(0, 'export const woken = true;');

    await wokenRoom.webSocketMessage(
      ws1 as unknown as WebSocket,
      encodeYjsUpdate(clientDoc, capturedUpdate)
    );

    expect(ws1.sent).toHaveLength(0);
    expect(ws2.sent).toHaveLength(1);
    expect(closedWs.sent).toHaveLength(0);

    // Verify peer doc applies the broadcast and matches clientDoc
    const peerDoc = new Y.Doc();
    applySyncPayloadToDoc(peerDoc, ws2.sent[0]);
    expect(peerDoc.getText('src/App.tsx').toString()).toBe('export const woken = true;');

    // Verify awareness messageType=1 broadcasts to open peers only
    const awarenessPayload = new Uint8Array([1, 2, 3, 4]).buffer;
    await wokenRoom.webSocketMessage(ws1 as unknown as WebSocket, awarenessPayload);
    expect(ws2.sent).toHaveLength(2);
    expect(closedWs.sent).toHaveLength(0);
  });

  it('persists Yjs state across DO restart/eviction and syncs rehydrated state to newly connected clients (CF-02)', async () => {
    const { ctx, sockets } = createHibernatableMockCtx();
    let currentPair!: [MockWebSocket, MockWebSocket];
    installWorkersWebSocketGlobals((pair) => {
      currentPair = pair;
    });

    // Instance 1: client connects, sends edits, disconnects
    const room1 = new WorkspaceRoom(ctx as unknown as DurableObjectState, {});
    const res1 = await room1.fetch(
      new Request('https://api.test/room', {
        headers: roomHeaders('editor'),
      })
    );
    expect(res1.status).toBe(101);
    const serverWs1 = currentPair[1];

    const client1Doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    client1Doc.on('update', (u: Uint8Array) => updates.push(u));
    client1Doc.getText('src/index.ts').insert(0, 'const persisted = "survives-restart";');

    await room1.webSocketMessage(
      serverWs1 as unknown as WebSocket,
      encodeYjsUpdate(client1Doc, updates[0])
    );

    room1.webSocketClose(serverWs1 as unknown as WebSocket, 1000, 'client disconnect', true);
    sockets.delete(serverWs1);

    // Simulate complete DO eviction & restart with same persisted storage
    const { ctx: restartedCtx } = createHibernatableMockCtx(
      new Map<string, unknown>([['docState', await ctx.storage.get('docState')]])
    );
    const room2 = new WorkspaceRoom(restartedCtx as unknown as DurableObjectState, {});
    // Allow blockConcurrencyWhile hydration microtasks to settle
    await Promise.resolve();

    await room2.fetch(
      new Request('https://api.test/room', {
        headers: roomHeaders('viewer'),
      })
    );
    const serverWs2 = currentPair[1];

    // Server sends SyncStep1 to newly connected client; client responds with SyncStep2/SyncStep1
    expect(serverWs2.sent.length).toBeGreaterThanOrEqual(1);
    const client2Doc = new Y.Doc();
    const step2Reply = applySyncPayloadToDoc(client2Doc, serverWs2.sent[0]);
    if (step2Reply) {
      await room2.webSocketMessage(serverWs2 as unknown as WebSocket, step2Reply.slice().buffer);
    }

    // Also client2 sends its own SyncStep1 so room2 sends SyncStep2 with persisted docState
    const client2Step1 = encoding.createEncoder();
    encoding.writeVarUint(client2Step1, 0);
    syncProtocol.writeSyncStep1(client2Step1, client2Doc);
    await room2.webSocketMessage(
      serverWs2 as unknown as WebSocket,
      encoding.toUint8Array(client2Step1).slice().buffer
    );

    for (const msg of serverWs2.sent) {
      applySyncPayloadToDoc(client2Doc, msg);
    }

    expect(client2Doc.getText('src/index.ts').toString()).toBe(
      'const persisted = "survives-restart";'
    );
  });

  it('allows viewer sync and awareness while keeping viewer writes out of peers and persisted state after wake and reconnect', async () => {
    const { ctx, storageMap } = createHibernatableMockCtx();
    let socket!: MockWebSocket;
    installWorkersWebSocketGlobals((pair) => {
      socket = pair[1];
    });
    const connect = (room: WorkspaceRoom, role?: string) =>
      room.fetch(
        new Request('https://api.test/room', {
          headers: role ? roomHeaders(role) : { Upgrade: 'websocket' },
        })
      );
    const initialRoom = new WorkspaceRoom(ctx as unknown as DurableObjectState, {});
    expect((await connect(initialRoom)).status).toBe(403);
    await connect(initialRoom, 'editor');
    const editor = socket;
    await connect(initialRoom, 'viewer');
    const viewer = socket;

    const wokenRoom = new WorkspaceRoom(ctx as unknown as DurableObjectState, {});
    const send = (client: MockWebSocket, frame: ArrayBuffer) =>
      wokenRoom.webSocketMessage(client as unknown as WebSocket, frame);
    const editorDoc = new Y.Doc();
    editorDoc.getText('shared.ts').insert(0, 'authorized editor');
    await send(editor, encodeYjsUpdate(editorDoc, Y.encodeStateAsUpdate(editorDoc)));
    const editorState = storageMap.get('docState');
    expect(editorState).toBeInstanceOf(Uint8Array);
    const viewerDoc = new Y.Doc();
    applySyncPayloadToDoc(viewerDoc, viewer.sent[1]);
    expect(viewerDoc.getText('shared.ts').toString()).toBe('authorized editor');

    const proposedDoc = new Y.Doc();
    proposedDoc.getText('shared.ts').insert(0, 'viewer edit');
    const syncStep2 = encoding.createEncoder();
    encoding.writeVarUint(syncStep2, 0);
    syncProtocol.writeSyncStep2(syncStep2, proposedDoc);
    const proposedUpdate = encodeYjsUpdate(proposedDoc, Y.encodeStateAsUpdate(proposedDoc));
    expect(editor.sent).toHaveLength(1);
    await send(viewer, encoding.toUint8Array(syncStep2).slice().buffer);
    await send(createMockWebSocket(), proposedUpdate);
    expect(editor.sent).toHaveLength(1);
    await send(viewer, new Uint8Array([1, 0]).buffer);
    expect(editor.sent).toHaveLength(2);
    // An edit from a viewer is dropped and ends the connection (ADR-015).
    expect(viewer.readyState).toBe(1);
    await send(viewer, proposedUpdate);
    expect(viewer.readyState).toBe(3);
    expect(editor.sent).toHaveLength(2);
    expect(storageMap.get('docState')).toBe(editorState);

    wokenRoom.webSocketClose(viewer as unknown as WebSocket, 1000, 'reconnect', true);
    await connect(wokenRoom, 'viewer');
    await send(socket, encoding.toUint8Array(syncStep2).slice().buffer);
    expect(editor.sent).toHaveLength(2);
    const step1 = encoding.createEncoder();
    encoding.writeVarUint(step1, 0);
    syncProtocol.writeSyncStep1(step1, new Y.Doc());
    await send(socket, encoding.toUint8Array(step1).slice().buffer);
    const reconnectedDoc = new Y.Doc();
    applySyncPayloadToDoc(reconnectedDoc, socket.sent[1]);
    expect(reconnectedDoc.getText('shared.ts').toString()).toBe('authorized editor');
    expect(storageMap.get('docState')).toBe(editorState);
  });

  it('handles storage persistence errors, string messages, and webSocketError cleanly', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failingSocket = {
      readyState: 1,
      send: () => {
        throw new Error('broken socket');
      },
      close: vi.fn(),
      deserializeAttachment: () => identity('editor'),
    } as unknown as WebSocket;

    const senderSocket = createMockWebSocket(1, 'owner');
    const ctx = {
      blockConcurrencyWhile: async (cb: () => Promise<void>) => {
        await cb();
      },
      storage: {
        get: async () => undefined,
        put: async () => {
          throw new Error('storage write failed');
        },
      },
      acceptWebSocket: () => {},
      getWebSockets: () => [senderSocket, failingSocket],
    } as unknown as DurableObjectState;

    const room = new WorkspaceRoom(ctx, {});

    // String messages are ignored gracefully
    await room.webSocketMessage(senderSocket as unknown as WebSocket, 'ping');

    // Update triggers broadcast error and storage put error without throwing
    const doc = new Y.Doc();
    let update!: Uint8Array;
    doc.on('update', (u: Uint8Array) => {
      update = u;
    });
    doc.getText('a.ts').insert(0, 'x');
    await expect(
      room.webSocketMessage(senderSocket as unknown as WebSocket, encodeYjsUpdate(doc, update))
    ).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalled();

    room.webSocketError(failingSocket, new Error('socket failure'));
    expect(
      (failingSocket as unknown as { close: ReturnType<typeof vi.fn> }).close
    ).toHaveBeenCalled();
  });
});
