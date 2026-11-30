import { DurableObject } from 'cloudflare:workers';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';

const WS_READY_STATE_OPEN = 1;

export class WorkspaceRoom extends DurableObject<Cloudflare.Env> {
  private doc: Y.Doc;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.doc = new Y.Doc();

    this.ctx.blockConcurrencyWhile(async () => {
      const stored = await this.ctx.storage.get<Uint8Array | ArrayBuffer>('docState');
      if (stored) {
        Y.applyUpdate(this.doc, new Uint8Array(stored));
      }
    });
  }

  private isSocketOpen(socket: WebSocket): boolean {
    const state = (socket as unknown as { readyState?: number }).readyState;
    return state === undefined || state === WS_READY_STATE_OPEN;
  }

  private broadcast(sender: WebSocket, message: ArrayBuffer | string): void {
    const sockets = typeof this.ctx.getWebSockets === 'function' ? this.ctx.getWebSockets() : [];
    for (const session of sockets) {
      if (session === sender || !this.isSocketOpen(session)) {
        continue;
      }
      try {
        session.send(message);
      } catch (err) {
        console.error('WorkspaceRoom broadcast error', err);
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }

    const [client, server] = Object.values(new WebSocketPair());

    this.ctx.acceptWebSocket(server);

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // messageSync
    syncProtocol.writeSyncStep1(encoder, this.doc);
    server.send(encoding.toUint8Array(encoder));

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    if (typeof message === 'string') return;

    try {
      const decoder = decoding.createDecoder(new Uint8Array(message));
      const messageType = decoding.readVarUint(decoder);

      if (messageType === 0) {
        // messageSync
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 0); // messageSync
        const syncMessageType = syncProtocol.readSyncMessage(decoder, encoder, this.doc, null);

        if (encoding.length(encoder) > 1) {
          ws.send(encoding.toUint8Array(encoder));
        }

        if (
          syncMessageType === syncProtocol.messageYjsSyncStep2 ||
          syncMessageType === syncProtocol.messageYjsUpdate
        ) {
          this.broadcast(ws, message);
          const state = Y.encodeStateAsUpdate(this.doc);
          try {
            await this.ctx.storage.put('docState', state);
          } catch (persistErr) {
            console.error('WorkspaceRoom storage persistence error', persistErr);
          }
        }
      } else if (messageType === 1 || messageType === 2) {
        // Broadcast awareness (1) or other protocol messages to all other clients
        this.broadcast(ws, message);
      }
    } catch (e) {
      console.error('Yjs sync error', e);
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): void {
    try {
      if (this.isSocketOpen(ws)) {
        ws.close(code, reason);
      }
    } catch {
      // Ignore already-closed sockets
    }
  }

  webSocketError(ws: WebSocket, _error: unknown): void {
    try {
      if (this.isSocketOpen(ws)) {
        ws.close(1011, 'WebSocket error');
      }
    } catch {
      // Ignore already-closed sockets
    }
  }
}
