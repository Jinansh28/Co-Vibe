import { DurableObject } from 'cloudflare:workers';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import { fromBase64UrlEncoded } from 'lib0/buffer.js';
import { PairingRedeemSchema, pairingProofPayload } from '@co-vibe/protocol';
import type { StoredPairing } from '../routes/runtimePairing.js';
import { WORKSPACE_ROLE_HEADER } from '../routes/workspaceWs.js';

const WS_READY_STATE_OPEN = 1;
const PAIRING_KEY_PREFIX = 'runtimePairing:';

function isWorkspaceRole(role: unknown): role is 'owner' | 'editor' | 'viewer' {
  return role === 'owner' || role === 'editor' || role === 'viewer';
}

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
    const pairingPath = new URL(request.url).pathname.match(
      /^\/internal\/runtime-pairing\/([\da-f-]{36})$/i
    );
    if (pairingPath) return this.runtimePairing(request, pairingPath[1]);

    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }

    const role = request.headers.get(WORKSPACE_ROLE_HEADER);
    if (!isWorkspaceRole(role)) return new Response('Missing workspace role', { status: 403 });

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(role);

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // messageSync
    syncProtocol.writeSyncStep1(encoder, this.doc);
    server.send(encoding.toUint8Array(encoder));

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  private async runtimePairing(request: Request, challengeId: string): Promise<Response> {
    const key = PAIRING_KEY_PREFIX + challengeId;
    if (request.method === 'PUT') {
      const pairing = await request.json<StoredPairing>();
      const existing = await this.ctx.storage.list<StoredPairing>({ prefix: PAIRING_KEY_PREFIX });
      for (const [id, entry] of existing) {
        if (entry.expiresAt <= Date.now()) await this.ctx.storage.delete(id);
      }
      await this.ctx.storage.put(key, pairing);
      return new Response(null, { status: 204 });
    }

    const input = PairingRedeemSchema.safeParse(await request.json().catch(() => null));
    const denied = () => new Response(null, { status: 401 });
    if (!input.success || input.data.challengeId !== challengeId) return denied();
    const pairing = await this.ctx.storage.get<StoredPairing>(key);
    if (
      !pairing ||
      pairing.workspaceId !== input.data.workspaceId ||
      pairing.expiresAt <= Date.now()
    ) {
      return denied();
    }

    try {
      const publicKey = await crypto.subtle.importKey(
        'raw',
        fromBase64UrlEncoded(pairing.publicKey),
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
      const verified = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        fromBase64UrlEncoded(input.data.proof),
        pairingProofPayload(input.data)
      );
      if (!verified) return denied();
    } catch {
      return denied();
    }

    // The key holder gets one attempt. An invalid proof never consumes a challenge.
    if (!(await this.ctx.storage.delete(key))) return denied();
    if (pairing.expiresAt <= Date.now() || pairing.code !== input.data.code) return denied();
    return Response.json({ runtimeId: pairing.runtimeId, userId: pairing.userId });
  }

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string): Promise<void> {
    if (typeof message === 'string') return;
    const role: unknown = ws.deserializeAttachment();
    if (!isWorkspaceRole(role)) {
      ws.close(1008, 'Workspace authorization required');
      return;
    }

    try {
      const decoder = decoding.createDecoder(new Uint8Array(message));
      const messageType = decoding.readVarUint(decoder);

      if (messageType === 0) {
        const syncMessageType = decoding.readVarUint(decoder);
        if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, 0); // messageSync
          syncProtocol.readSyncStep1(decoder, encoder, this.doc);
          ws.send(encoding.toUint8Array(encoder));
        } else if (
          role !== 'viewer' &&
          (syncMessageType === syncProtocol.messageYjsSyncStep2 ||
            syncMessageType === syncProtocol.messageYjsUpdate)
        ) {
          syncProtocol.readSyncStep2(decoder, this.doc, null);
          this.broadcast(ws, message);
          const state = Y.encodeStateAsUpdate(this.doc);
          try {
            await this.ctx.storage.put('docState', state);
          } catch (persistErr) {
            console.error('WorkspaceRoom storage persistence error', persistErr);
          }
        }
      } else if (messageType === 1) {
        // Awareness is available to read-only collaborators.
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
