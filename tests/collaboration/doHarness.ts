import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import { WorkspaceRoom } from '../../apps/api/src/durable-objects/WorkspaceRoom.js';
import { WORKSPACE_ROLE_HEADER } from '../../apps/api/src/routes/workspaceWs.js';

export interface HarnessSocket {
  readyState: number;
  send: (data: ArrayBuffer | Uint8Array | string) => void;
  close: (code?: number, reason?: string) => void;
  serializeAttachment?: (value: unknown) => void;
  deserializeAttachment?: () => unknown;
}

export interface RoomHarnessOptions {
  /** Simulated one-way network latency in milliseconds (default: 0). */
  networkDelayMs?: number;
  /** Optional jitter in milliseconds added to one-way latency (default: 0). */
  jitterMs?: number;
}

export interface SimulatedClient {
  id: string;
  doc: Y.Doc;
  disconnect: () => void;
  waitForSync: () => Promise<void>;
}

/**
 * In-memory Durable Object harness executing real `WorkspaceRoom` instances
 * with hibernatable `ctx.getWebSockets()` and persisted `ctx.storage`.
 */
export class WorkspaceRoomHarness {
  public readonly storage = new Map<string, unknown>();
  public readonly sockets = new Set<HarnessSocket>();
  public room: WorkspaceRoom;
  private readonly networkDelayMs: number;
  private readonly jitterMs: number;
  private readonly OriginalResponse = globalThis.Response;
  private readonly originalWebSocketPair = (globalThis as Record<string, unknown>).WebSocketPair;

  constructor(options: RoomHarnessOptions = {}) {
    this.networkDelayMs = options.networkDelayMs ?? 0;
    this.jitterMs = options.jitterMs ?? 0;
    this.room = this.instantiateRoom();
  }

  private instantiateRoom(): WorkspaceRoom {
    const ctx = {
      blockConcurrencyWhile: async (cb: () => Promise<void>) => {
        await cb();
      },
      storage: {
        get: async <T>(key: string): Promise<T | undefined> =>
          this.storage.get(key) as T | undefined,
        put: async (key: string, value: unknown) => {
          this.storage.set(key, value);
        },
      },
      acceptWebSocket: (ws: HarnessSocket) => {
        this.sockets.add(ws);
      },
      getWebSockets: () => Array.from(this.sockets),
    } as unknown as DurableObjectState;

    return new WorkspaceRoom(ctx, {});
  }

  public restartRoom(): void {
    this.sockets.clear();
    this.room = this.instantiateRoom();
  }

  public getPersistedByteLength(): number {
    const stored = this.storage.get('docState');
    if (stored instanceof Uint8Array) return stored.byteLength;
    if (stored instanceof ArrayBuffer) return stored.byteLength;
    return 0;
  }

  private scheduleDelivery(fn: () => void | Promise<void>): void {
    const delay =
      this.networkDelayMs + (this.jitterMs > 0 ? Math.floor(Math.random() * this.jitterMs) : 0);
    if (delay <= 0) {
      queueMicrotask(() => {
        void fn();
      });
    } else {
      setTimeout(() => {
        void fn();
      }, delay);
    }
  }

  public async connectClient(clientId: string): Promise<SimulatedClient> {
    const doc = new Y.Doc();
    let synced = false;
    let resolveSync!: () => void;
    const syncPromise = new Promise<void>((resolve) => {
      resolveSync = resolve;
    });

    const markSynced = () => {
      if (!synced) {
        synced = true;
        resolveSync();
      }
    };

    let serverWs!: HarnessSocket;
    let clientWs!: HarnessSocket;
    let disconnected = false;
    let attachment: unknown;

    const deliverToClient = (payload: ArrayBuffer | Uint8Array | string) => {
      if (disconnected || typeof payload === 'string') return;
      const bytes = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
      this.scheduleDelivery(() => {
        if (disconnected) return;
        const decoder = decoding.createDecoder(bytes);
        const msgType = decoding.readVarUint(decoder);
        if (msgType !== 0) return;

        const replyEncoder = encoding.createEncoder();
        encoding.writeVarUint(replyEncoder, 0);
        const syncType = syncProtocol.readSyncMessage(decoder, replyEncoder, doc, 'remote');
        if (syncType === syncProtocol.messageYjsSyncStep2) {
          markSynced();
        }
        if (encoding.length(replyEncoder) > 1) {
          const replyBytes = encoding.toUint8Array(replyEncoder).slice().buffer;
          this.scheduleDelivery(() => {
            if (!disconnected) {
              void this.room.webSocketMessage(serverWs as unknown as WebSocket, replyBytes);
            }
          });
        }
      });
    };

    (globalThis as Record<string, unknown>).WebSocketPair = class {
      0: HarnessSocket;
      1: HarnessSocket;
      constructor() {
        clientWs = {
          readyState: 1,
          send: () => {},
          close: () => {
            clientWs.readyState = 3;
          },
        };
        serverWs = {
          readyState: 1,
          send: deliverToClient,
          close: () => {
            serverWs.readyState = 3;
          },
          serializeAttachment: (value) => {
            attachment = value;
          },
          deserializeAttachment: () => attachment,
        };
        this[0] = clientWs;
        this[1] = serverWs;
      }
    };

    const OriginalResponse = this.OriginalResponse;
    globalThis.Response = class extends OriginalResponse {
      readonly webSocket?: unknown;
      constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
        if (init?.status === 101) {
          super(body, { ...init, status: 200 });
          Object.defineProperty(this, 'status', { value: 101 });
          this.webSocket = init.webSocket;
        } else {
          super(body, init);
        }
      }
    } as typeof Response;

    try {
      const res = await this.room.fetch(
        new Request('https://api.test/api/v1/workspaces/ws-harness/room', {
          headers: { Upgrade: 'websocket', [WORKSPACE_ROLE_HEADER]: 'editor' },
        })
      );
      if (res.status !== 101) {
        throw new Error(`Expected WebSocket upgrade 101, got ${res.status}`);
      }
    } finally {
      if (this.originalWebSocketPair === undefined) {
        delete (globalThis as Record<string, unknown>).WebSocketPair;
      } else {
        (globalThis as Record<string, unknown>).WebSocketPair = this.originalWebSocketPair;
      }
      globalThis.Response = OriginalResponse;
    }

    // Client also initiates SyncStep1 so empty rooms resolve sync promptly
    const step1Encoder = encoding.createEncoder();
    encoding.writeVarUint(step1Encoder, 0);
    syncProtocol.writeSyncStep1(step1Encoder, doc);
    const step1Payload = encoding.toUint8Array(step1Encoder).slice().buffer;
    this.scheduleDelivery(() => {
      if (!disconnected) {
        void this.room.webSocketMessage(serverWs as unknown as WebSocket, step1Payload);
      }
    });

    const onDocUpdate = (update: Uint8Array, origin: unknown) => {
      if (disconnected || origin === 'remote') return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeUpdate(enc, update);
      const buf = encoding.toUint8Array(enc).slice().buffer;
      this.scheduleDelivery(() => {
        if (!disconnected) {
          void this.room.webSocketMessage(serverWs as unknown as WebSocket, buf);
        }
      });
    };
    doc.on('update', onDocUpdate);

    return {
      id: clientId,
      doc,
      waitForSync: () => syncPromise,
      disconnect: () => {
        if (disconnected) return;
        disconnected = true;
        doc.off('update', onDocUpdate);
        this.room.webSocketClose(serverWs as unknown as WebSocket, 1000, 'disconnect', true);
        this.sockets.delete(serverWs);
        doc.destroy();
      },
    };
  }
}
