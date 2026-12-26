import { DurableObject } from 'cloudflare:workers';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import { fromBase64UrlEncoded } from 'lib0/buffer.js';
import {
  PairingRedeemSchema,
  pairingProofPayload,
  ROOM_ACCESS_DENIED_CLOSE,
  ROOM_SAVE_STATUS_MESSAGE,
} from '@co-vibe/protocol';
import type { StoredPairing } from '../routes/runtimePairing.js';
import { ROOM_USER_HEADER, ROOM_WORKSPACE_HEADER } from '../routes/workspaceWs.js';
import { getProjectService } from '../services/projectService.js';
import { MAX_RECORD_BYTES_PER_DAY, ROOM_RECORD_PATH } from '../services/recordBudget.js';
import { ROOM_MEMBER_CHANGED_PATH } from '../services/roomAccess.js';
import { closeReply } from './closeReply.js';
import { DailyBudget } from './dailyBudget.js';
import { RoomDocument, rowsForSave } from './roomDocument.js';
import { canWrite, RoomAuthorizationQueue, type MembershipCheck } from './roomAuthorization.js';

const WS_READY_STATE_OPEN = 1;
const PAIRING_KEY_PREFIX = 'runtimePairing:';
/** WebSocket "Try Again Later". Clients reconnect and send their unsaved edits again. */
const RETRY_CLOSE = 1013;
const PRESENCE_MAX_AGE_MS = 5000;
const SWEEP_INTERVAL_MS = 30_000;
const MAX_QUEUED_BYTES = 16 * 1024 * 1024;

/**
 * All rooms together may write 100,000 rows a day on the free plan, and nobody can save after
 * that. A busy room first saves less often, which loses nothing. The pauses stay far below the 30
 * seconds of silence after which a browser gives the connection up.
 */
export const MAX_SAVED_ROWS_PER_DAY = 18_000;
const SAVE_PAUSES = [
  { fromRows: 12_000, ms: 5000 },
  { fromRows: 6_000, ms: 1000 },
];

/** Who a socket belongs to. It deliberately holds no role. */
interface SocketIdentity {
  userId: string;
  workspaceId: string;
}

type RoomOperation =
  | { kind: 'join'; userId: string; workspaceId: string; response?: Response }
  | {
      kind: 'write';
      userId: string;
      socket: WebSocket;
      frame: ArrayBuffer;
      update: Uint8Array;
      edit: boolean;
    }
  | { kind: 'read'; userId: string; socket: WebSocket; stateVector: Uint8Array }
  | { kind: 'presence'; userId: string; socket: WebSocket; frame: ArrayBuffer }
  | { kind: 'sweep'; userId?: undefined };

function readIdentity(socket: WebSocket): SocketIdentity | null {
  const value = socket.deserializeAttachment() as Partial<SocketIdentity> | null | undefined;
  return typeof value?.userId === 'string' && typeof value.workspaceId === 'string'
    ? { userId: value.userId, workspaceId: value.workspaceId }
    : null;
}

export class WorkspaceRoom extends DurableObject<Cloudflare.Env> {
  private doc: Y.Doc;
  private readonly saved: RoomDocument;
  private readonly savedRows: DailyBudget;
  private readonly records: DailyBudget;
  private saveFailed = false;
  private workspaceId?: string;
  private queuedBytes = 0;
  /** Used for presence only. Document operations always wait for a new check. */
  private lastCheck?: MembershipCheck;
  /** Sockets this room closed. Frames still in flight from them are ignored. */
  private readonly closed = new WeakSet<WebSocket>();
  private readonly operations = new RoomAuthorizationQueue<RoomOperation>({
    loadRoles: (userIds, signal) => {
      if (!this.workspaceId) throw new Error('Room has no workspace');
      return getProjectService(this.env as never).getWorkspaceRoles(
        this.workspaceId,
        userIds,
        signal
      );
    },
    connectedUsers: () => this.openSockets().map(({ userId }) => userId),
    process: (batch, check) => this.process(batch, check),
    unavailable: (batch) => this.refuse(batch),
    pauseMs: () => {
      const rows = this.savedRows.usedToday();
      return SAVE_PAUSES.find(({ fromRows }) => rows >= fromRows)?.ms ?? 0;
    },
  });

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.doc = new Y.Doc();
    this.saved = new RoomDocument(this.ctx.storage);
    this.savedRows = new DailyBudget(this.ctx.storage, 'savedRows', 10, MAX_SAVED_ROWS_PER_DAY);
    this.records = new DailyBudget(
      this.ctx.storage,
      'recordBytes',
      64 * 1024,
      MAX_RECORD_BYTES_PER_DAY
    );

    this.ctx.blockConcurrencyWhile(async () => {
      for (const state of await this.saved.load()) Y.applyUpdate(this.doc, state);
      await this.savedRows.load();
      await this.records.load();
    });
  }

  private isSocketOpen(socket: WebSocket): boolean {
    const state = (socket as unknown as { readyState?: number }).readyState;
    return state === undefined || state === WS_READY_STATE_OPEN;
  }

  private openSockets(): Array<SocketIdentity & { socket: WebSocket }> {
    const open = [];
    for (const socket of this.ctx.getWebSockets()) {
      if (this.closed.has(socket) || !this.isSocketOpen(socket)) continue;
      const identity = readIdentity(socket);
      if (!identity) continue;
      this.workspaceId ??= identity.workspaceId;
      open.push({ socket, ...identity });
    }
    return open;
  }

  private closeSocket(socket: WebSocket, code: number, reason: string): void {
    this.closed.add(socket);
    try {
      socket.close(code, reason);
    } catch {
      // Ignore already-closed sockets
    }
  }

  /**
   * Presence also goes back to its sender. A browser that hears nothing for 30 seconds gives the
   * connection up, and a person who is alone in the room would hear nothing else.
   */
  private sharePresence(message: ArrayBuffer, check: MembershipCheck): void {
    this.broadcast(null, message, check);
  }

  /** Sends only to users this check confirmed as current members. */
  private broadcast(
    sender: WebSocket | null,
    message: ArrayBuffer | Uint8Array,
    check: MembershipCheck
  ): void {
    for (const { socket, userId } of this.openSockets()) {
      if (socket === sender || !check.roles.has(userId)) continue;
      try {
        socket.send(message);
      } catch (err) {
        console.error('WorkspaceRoom broadcast error', err);
      }
    }
  }

  private saveStatusMessage(): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, ROOM_SAVE_STATUS_MESSAGE);
    encoding.writeVarUint(encoder, this.saveFailed ? 0 : 1);
    return encoding.toUint8Array(encoder);
  }

  /**
   * The storage, the maximum size of a document or the limit of the day can still refuse a save, so
   * a failure has to reach the people whose edits are at risk.
   * Batches run one at a time, so saves never overlap. Returns whether the status changed.
   */
  private async saveDocument(): Promise<boolean> {
    const state = Y.encodeStateAsUpdate(this.doc);
    let failed = false;
    try {
      if (!(await this.savedRows.take(rowsForSave(state.byteLength))))
        throw new Error('This room has reached its limit of saved rows for today.');
      await this.saved.save(state);
    } catch (err) {
      failed = true;
      console.error('WorkspaceRoom document was not saved', {
        roomId: this.ctx.id?.toString(),
        bytes: state.byteLength,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    const changed = failed !== this.saveFailed;
    this.saveFailed = failed;
    return changed;
  }

  /** Everything here is judged by one check that started after the whole batch arrived. */
  private async process(batch: RoomOperation[], check: MembershipCheck): Promise<void> {
    this.lastCheck = check;
    for (const { socket, userId } of this.openSockets()) {
      if (check.users.has(userId) && !check.roles.has(userId))
        this.closeSocket(socket, ROOM_ACCESS_DENIED_CLOSE, 'Workspace access removed');
    }

    const applied: Array<{ socket: WebSocket; frame: ArrayBuffer }> = [];
    for (const item of batch) {
      if (item.kind !== 'write' || this.closed.has(item.socket)) continue;
      if (!canWrite(check.roles.get(item.userId))) {
        // Yjs clients answer the handshake with their state, viewers included. That reply is
        // dropped. An actual edit means the client still believes it may write.
        if (item.edit)
          this.closeSocket(item.socket, ROOM_ACCESS_DENIED_CLOSE, 'Workspace is read-only');
        continue;
      }
      try {
        Y.applyUpdate(this.doc, item.update);
        applied.push(item);
      } catch (err) {
        console.error('Yjs sync error', err);
      }
    }

    if (applied.length > 0) {
      const statusChanged = await this.saveDocument();
      for (const { socket, frame } of applied) this.broadcast(socket, frame, check);
      if (statusChanged) this.broadcast(null, this.saveStatusMessage(), check);
    }

    for (const item of batch) {
      if (item.kind === 'join') {
        item.response = check.roles.has(item.userId)
          ? this.accept(item)
          : new Response('Forbidden', { status: 403 });
      } else if (item.kind === 'read' || item.kind === 'presence') {
        if (this.closed.has(item.socket) || !check.roles.has(item.userId)) continue;
        if (item.kind === 'presence') this.sharePresence(item.frame, check);
        else this.sendDocument(item.socket, item.stateVector);
      }
    }
  }

  /** Fails closed: nothing is applied or sent, and clients that were waiting retry. */
  private refuse(batch: RoomOperation[]): void {
    for (const item of batch) {
      if ((item.kind === 'write' || item.kind === 'read') && !this.closed.has(item.socket))
        this.closeSocket(item.socket, RETRY_CLOSE, 'Workspace authorization unavailable');
    }
  }

  private sendDocument(socket: WebSocket, stateVector: Uint8Array): void {
    try {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0); // messageSync
      syncProtocol.writeSyncStep2(encoder, this.doc, stateVector);
      socket.send(encoding.toUint8Array(encoder));
    } catch (err) {
      console.error('Yjs sync error', err);
    }
  }

  private accept({ userId, workspaceId }: SocketIdentity): Response {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId, workspaceId } satisfies SocketIdentity);

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // messageSync
    syncProtocol.writeSyncStep1(encoder, this.doc);
    server.send(encoding.toUint8Array(encoder));
    if (this.saveFailed) server.send(this.saveStatusMessage());

    return new Response(null, { status: 101, webSocket: client });
  }

  async fetch(request: Request): Promise<Response> {
    const pairingPath = new URL(request.url).pathname.match(
      /^\/internal\/runtime-pairing\/([\da-f-]{36})$/i
    );
    if (pairingPath) return this.runtimePairing(request, pairingPath[1]);
    if (new URL(request.url).pathname === ROOM_MEMBER_CHANGED_PATH)
      return this.memberChanged(request);
    if (new URL(request.url).pathname === ROOM_RECORD_PATH) {
      const { bytes } = await request.json<{ bytes: number }>();
      return new Response(null, { status: (await this.records.take(bytes)) ? 204 : 429 });
    }

    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }

    // Only the Worker can reach this object, and it sets both headers from verified values.
    const userId = request.headers.get(ROOM_USER_HEADER);
    const workspaceId = request.headers.get(ROOM_WORKSPACE_HEADER);
    if (!userId || !workspaceId) return new Response('Missing room identity', { status: 403 });
    this.openSockets();
    this.workspaceId ??= workspaceId;
    if (this.workspaceId !== workspaceId) return new Response('Wrong room', { status: 403 });

    const join: RoomOperation = { kind: 'join', userId, workspaceId };
    await this.operations.submit(join);
    if (join.response?.status === 101 && (await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + SWEEP_INTERVAL_MS);
    return join.response ?? new Response('Workspace authorization unavailable', { status: 503 });
  }

  /** The client reads its role again after this close code, and reconnects if it still may. */
  private async memberChanged(request: Request): Promise<Response> {
    const { userId } = await request.json<{ userId: string }>();
    // Presence may use a recent check, which is out of date now.
    this.lastCheck = undefined;
    for (const open of this.openSockets())
      if (open.userId === userId)
        this.closeSocket(open.socket, ROOM_ACCESS_DENIED_CLOSE, 'Workspace access changed');
    return new Response(null, { status: 204 });
  }

  /** Closes idle sockets of removed members, which no document traffic would reveal. */
  async alarm(): Promise<void> {
    if (this.openSockets().length === 0) return;
    await this.ctx.storage.setAlarm(Date.now() + SWEEP_INTERVAL_MS);
    await this.operations.submit({ kind: 'sweep' });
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
    if (typeof message === 'string' || this.closed.has(ws)) return;
    const identity = readIdentity(ws);
    if (!identity) {
      ws.close(1008, 'Workspace authorization required');
      return;
    }
    this.workspaceId ??= identity.workspaceId;

    const operation = this.parse(ws, identity.userId, message);
    if (!operation) return;
    if (operation.kind === 'presence') {
      const recent = this.lastCheck;
      if (
        recent?.users.has(identity.userId) &&
        Date.now() - recent.startedAt < PRESENCE_MAX_AGE_MS
      ) {
        if (recent.roles.has(identity.userId)) this.sharePresence(message, recent);
        return;
      }
    }

    if (this.queuedBytes + message.byteLength > MAX_QUEUED_BYTES) {
      this.closeSocket(ws, RETRY_CLOSE, 'Room is busy');
      return;
    }
    this.queuedBytes += message.byteLength;
    await this.operations.submit(operation);
    this.queuedBytes -= message.byteLength;
  }

  private parse(socket: WebSocket, userId: string, frame: ArrayBuffer): RoomOperation | null {
    try {
      const decoder = decoding.createDecoder(new Uint8Array(frame));
      const messageType = decoding.readVarUint(decoder);
      // Awareness is available to read-only collaborators.
      if (messageType === 1) return { kind: 'presence', userId, socket, frame };
      if (messageType !== 0) return null;
      const syncType = decoding.readVarUint(decoder);
      if (syncType === syncProtocol.messageYjsSyncStep1)
        return { kind: 'read', userId, socket, stateVector: decoding.readVarUint8Array(decoder) };
      const edit = syncType === syncProtocol.messageYjsUpdate;
      if (!edit && syncType !== syncProtocol.messageYjsSyncStep2) return null;
      const update = decoding.readVarUint8Array(decoder);
      return { kind: 'write', userId, socket, frame, update, edit };
    } catch (err) {
      console.error('Yjs sync error', err);
      return null;
    }
  }

  /**
   * The client closed the connection and waits for an answer. The socket is not added to `closed`,
   * because its last edits may still wait for a membership check and must not be lost.
   */
  webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): void {
    try {
      ws.close(...closeReply(code, reason));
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
