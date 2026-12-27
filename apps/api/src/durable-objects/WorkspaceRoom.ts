import { DurableObject } from 'cloudflare:workers';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import { fromBase64UrlEncoded } from 'lib0/buffer.js';
import {
  decodeRoomFill,
  encodeRoomFill,
  PairingRedeemSchema,
  pairingProofPayload,
  ROOM_ACCESS_DENIED_CLOSE,
  ROOM_FILL_MESSAGE,
  ROOM_SAVE_STATUS_MESSAGE,
} from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import type { StoredPairing } from '../routes/runtimePairing.js';
import { ROOM_USER_HEADER, ROOM_WORKSPACE_HEADER } from '../routes/workspaceWs.js';
import { getProjectService } from '../services/projectService.js';
import { JOIN_ATTEMPT_PATH, type JoinAttempt } from '../services/joinAttempts.js';
import { roomObject } from '../services/roomObject.js';
import { MAX_RECORD_BYTES_PER_DAY, ROOM_RECORD_PATH } from '../services/recordBudget.js';
import { ROOM_MEMBER_CHANGED_PATH } from '../services/roomAccess.js';
import { closeReply } from './closeReply.js';
import { DailyBudget } from './dailyBudget.js';
import {
  MAX_OWNER_ROWS_PER_DAY,
  OWNER_ROWS_PATH,
  OwnerRows,
  type OwnerRowsAnswer,
  type OwnerRowsRequest,
} from './ownerRows.js';
import { RoomDocument, rowsForSave } from './roomDocument.js';
import { canWrite, RoomAuthorizationQueue, type MembershipCheck } from './roomAuthorization.js';
import { SaveSchedule } from './saveSchedule.js';

const WS_READY_STATE_OPEN = 1;
const PAIRING_KEY_PREFIX = 'runtimePairing:';
/** WebSocket "Try Again Later". Clients reconnect and send their unsaved edits again. */
const RETRY_CLOSE = 1013;
const PRESENCE_MAX_AGE_MS = 5000;
const SWEEP_INTERVAL_MS = 30_000;
const MAX_QUEUED_BYTES = 16 * 1024 * 1024;
const OWNER_ROWS_TIMEOUT_MS = 2000;

/** Who a socket belongs to. It deliberately holds no role. */
interface SocketIdentity {
  userId: string;
  workspaceId: string;
}

/** What stays with a socket while Cloudflare puts the room to sleep. */
interface SocketAttachment extends SocketIdentity {
  /** The room had text that it could not save, and forgets that text when it sleeps. */
  unsaved?: true;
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
  | { kind: 'fill'; userId: string; socket: WebSocket; path: string; text: string }
  | { kind: 'presence'; userId: string; socket: WebSocket; frame: ArrayBuffer }
  | { kind: 'receipt'; userId: string; socket: WebSocket }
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
  private readonly savedRows = new OwnerRows((body) => this.askOwner(body));
  private ownerId?: string | null;
  /** Only for the object that counts for an owner. It is no room. */
  private readonly ownerRows: DailyBudget;
  private readonly records: DailyBudget;
  /** Only for an object that counts the attempts of one account or network to join a project. */
  private readonly joinAttempts: DailyBudget;
  private saveFailed = false;
  /** People still have to hear about a changed save status. */
  private statusDue = false;
  private readonly saves = new SaveSchedule(
    () => this.saveDocument(),
    () => this.savedRows.pauseMs
  );
  /** Browsers repeat what the room already knows, and that must not use up the rows of a day. */
  private changed = false;
  /** 1 when the owner's allowance of the day is nearly used up, 2 when it refused the last save. */
  private saveLimit: 0 | 1 | 2 = 0;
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
  });

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.doc = new Y.Doc();
    this.saved = new RoomDocument(this.ctx.storage);
    this.ownerRows = new DailyBudget(this.ctx.storage, 'ownerRows', 0, MAX_OWNER_ROWS_PER_DAY);
    this.records = new DailyBudget(
      this.ctx.storage,
      'recordBytes',
      64 * 1024,
      MAX_RECORD_BYTES_PER_DAY
    );
    this.joinAttempts = new DailyBudget(this.ctx.storage, 'joinAttempts', 0, 0);

    this.ctx.blockConcurrencyWhile(async () => {
      for (const state of await this.saved.load()) Y.applyUpdate(this.doc, state);
      this.doc.on('update', () => (this.changed = true));
      await this.ownerRows.load();
      await this.records.load();
      await this.joinAttempts.load();
      this.recoverUnsaved();
    });
  }

  /**
   * After a failed save, the room may have slept and lost the text, while the browsers stayed
   * connected and still have it. So it asks them for everything that the saved document lacks.
   */
  private recoverUnsaved(): void {
    const sockets = this.openSockets().filter(
      ({ socket }) => (socket.deserializeAttachment() as SocketAttachment).unsaved
    );
    if (!sockets.length) return;
    this.saveFailed = true;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // messageSync
    syncProtocol.writeSyncStep1(encoder, this.doc);
    for (const { socket } of sockets) this.send(socket, encoding.toUint8Array(encoder));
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
    void this.saveIfEmpty();
  }

  /** Nobody could send the text again now, so it must not wait for the end of a pause. */
  private async saveIfEmpty(): Promise<void> {
    if (this.openSockets().length > 0) return;
    if (this.saveFailed) this.saves.request();
    await this.saves.flush();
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
    if (this.saveLimit) encoding.writeVarUint(encoder, this.saveLimit);
    return encoding.toUint8Array(encoder);
  }

  /**
   * The storage, the maximum size of a document or the limit of the day can still refuse a save, so
   * a failure has to reach the people whose edits are at risk. Saves never overlap.
   */
  private async saveDocument(): Promise<void> {
    this.changed = false;
    const state = Y.encodeStateAsUpdate(this.doc);
    let failed = false;
    let refused = false;
    try {
      refused = !(await this.savedRows.take(rowsForSave(state.byteLength)));
      if (refused) throw new Error('The owner has no saved rows left for today.');
      await this.saved.save(state);
    } catch (err) {
      failed = true;
      console.error('WorkspaceRoom document was not saved', {
        roomId: this.ctx.id?.toString(),
        bytes: state.byteLength,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    const limit = refused ? 2 : this.savedRows.nearLimit ? 1 : 0;
    if (failed === this.saveFailed && limit === this.saveLimit) return;
    this.saveFailed = failed;
    this.saveLimit = limit;
    for (const { socket, userId, workspaceId } of this.openSockets()) {
      try {
        this.remember(socket, { userId, workspaceId });
      } catch (err) {
        console.error('WorkspaceRoom socket state error', err);
      }
    }
    this.statusDue = true;
    this.shareStatus();
  }

  private remember(socket: WebSocket, identity: SocketIdentity): void {
    const attachment: SocketAttachment = { ...identity };
    if (this.saveFailed) attachment.unsaved = true;
    socket.serializeAttachment(attachment);
  }

  /** Waits for the next membership check if a role just changed. */
  private shareStatus(): void {
    if (!this.statusDue || !this.lastCheck) return;
    this.statusDue = false;
    this.broadcast(null, this.saveStatusMessage(), this.lastCheck);
  }

  /**
   * Asks the object that counts for the owner of this workspace. This is no permission check, so
   * text is still saved if the count is not available.
   */
  private async askOwner(body: OwnerRowsRequest): Promise<OwnerRowsAnswer | null> {
    const env = this.env as unknown as Env['Bindings'];
    if (!env.WORKSPACE_ROOM || !this.workspaceId) return null;
    try {
      const signal = AbortSignal.timeout(OWNER_ROWS_TIMEOUT_MS);
      this.ownerId ??= await getProjectService(env).getWorkspaceOwner(this.workspaceId, signal);
      if (!this.ownerId) return null;
      const answer = await roomObject(env.WORKSPACE_ROOM, `owner:${this.ownerId}`, env).fetch(
        new Request('https://room' + OWNER_ROWS_PATH, {
          method: 'POST',
          body: JSON.stringify(body),
          signal,
        })
      );
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      return await answer.json<OwnerRowsAnswer>();
    } catch (err) {
      console.error('The saved rows of an owner were not counted', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  private async grantOwnerRows(request: Request): Promise<Response> {
    const { need, wanted } = await request.json<OwnerRowsRequest>();
    const left = MAX_OWNER_ROWS_PER_DAY - this.ownerRows.usedToday();
    const granted = left >= need ? Math.min(wanted, left) : 0;
    if (granted) await this.ownerRows.take(granted);
    const used = granted ? this.ownerRows.usedToday() : MAX_OWNER_ROWS_PER_DAY;
    return Response.json({ granted, used } satisfies OwnerRowsAnswer);
  }

  /** Everything here is judged by one check that started after the whole batch arrived. */
  private async process(batch: RoomOperation[], check: MembershipCheck): Promise<void> {
    this.lastCheck = check;
    for (const { socket, userId } of this.openSockets()) {
      if (check.users.has(userId) && !check.roles.has(userId))
        this.closeSocket(socket, ROOM_ACCESS_DENIED_CLOSE, 'Workspace access removed');
    }

    const applied: Array<{ socket: WebSocket | null; frame: ArrayBuffer | Uint8Array }> = [];
    for (const item of batch) {
      if ((item.kind !== 'write' && item.kind !== 'fill') || this.closed.has(item.socket)) continue;
      if (!canWrite(check.roles.get(item.userId))) {
        // Yjs clients answer the handshake with their state, viewers included. That reply is
        // dropped. An actual edit means the client still believes it may write.
        if (item.kind === 'fill' || item.edit)
          this.closeSocket(item.socket, ROOM_ACCESS_DENIED_CLOSE, 'Workspace is read-only');
        continue;
      }
      try {
        if (item.kind === 'fill') {
          const frame = this.fill(item.path, item.text);
          // Also for its sender, who did not insert the text.
          if (frame) applied.push({ socket: null, frame });
          continue;
        }
        Y.applyUpdate(this.doc, item.update);
        applied.push(item);
      } catch (err) {
        console.error('Yjs sync error', err);
      }
    }

    // Without new edits, the regular check tries a failed save again.
    const retry = this.saveFailed && batch.some(({ kind }) => kind === 'sweep');
    if (applied.length > 0 || retry) {
      // An edit that waits for an earlier one is part of the state, but does not change the text yet.
      const { pendingStructs, pendingDs } = this.doc.store;
      const toSave = this.changed || this.saveFailed || pendingStructs || pendingDs;
      for (const { socket, frame } of applied) this.broadcast(socket, frame, check);
      if (toSave) this.saves.request();
    }
    this.shareStatus();

    for (const item of batch) {
      if (item.kind === 'join') {
        item.response = check.roles.has(item.userId)
          ? this.accept(item)
          : new Response('Forbidden', { status: 403 });
      } else if (item.kind === 'read' || item.kind === 'presence') {
        if (this.closed.has(item.socket) || !check.roles.has(item.userId)) continue;
        if (item.kind === 'presence') this.sharePresence(item.frame, check);
        else this.sendDocument(item.socket, item.stateVector);
      } else if (item.kind === 'fill') {
        if (this.closed.has(item.socket) || !canWrite(check.roles.get(item.userId))) continue;
        // After the text itself, so that the sender knows that it has the text.
        this.send(item.socket, encodeRoomFill([item.path]));
      }
    }
    for (const item of batch)
      if (item.kind === 'receipt' && check.roles.has(item.userId)) void this.receipt(item.socket);
    void this.saveIfEmpty();
  }

  /** Answers only after a save that contains everything the browser sent before it asked. */
  private async receipt(socket: WebSocket): Promise<void> {
    await this.saves.settled();
    if (this.closed.has(socket) || !this.isSocketOpen(socket)) return;
    const status = [ROOM_SAVE_STATUS_MESSAGE, this.saveFailed ? 0 : 1, this.saveLimit, 1];
    this.send(socket, Uint8Array.from(status));
  }

  /**
   * Two browsers can open a new file at the same moment. Yjs would keep the text of both, so the
   * room inserts it, and only the first time. Returns the message for everybody.
   */
  private fill(path: string, text: string): Uint8Array | null {
    const target = this.doc.getText(path);
    if (target.length > 0 || !text) return null;
    let update: Uint8Array | undefined;
    const note = (change: Uint8Array) => (update = change);
    this.doc.on('update', note);
    try {
      target.insert(0, text);
    } finally {
      this.doc.off('update', note);
    }
    if (!update) return null;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // messageSync
    syncProtocol.writeUpdate(encoder, update);
    return encoding.toUint8Array(encoder);
  }

  private send(socket: WebSocket, message: Uint8Array): void {
    try {
      socket.send(message);
    } catch (err) {
      console.error('WorkspaceRoom send error', err);
    }
  }

  /** Fails closed: nothing is applied or sent, and clients that were waiting retry. */
  private refuse(batch: RoomOperation[]): void {
    for (const item of batch) {
      if (
        (item.kind === 'write' || item.kind === 'read' || item.kind === 'fill') &&
        !this.closed.has(item.socket)
      )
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
    this.remember(server, { userId, workspaceId });

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // messageSync
    syncProtocol.writeSyncStep1(encoder, this.doc);
    // In the same message, because a second one can disturb a client that leaves at once.
    encoding.writeUint8Array(encoder, encodeRoomFill([]));
    server.send(encoding.toUint8Array(encoder));
    if (this.saveFailed || this.saveLimit) server.send(this.saveStatusMessage());

    return new Response(null, { status: 101, webSocket: client });
  }

  async fetch(request: Request): Promise<Response> {
    const pairingPath = new URL(request.url).pathname.match(
      /^\/internal\/runtime-pairing\/([\da-f-]{36})$/i
    );
    if (pairingPath) return this.runtimePairing(request, pairingPath[1]);
    if (new URL(request.url).pathname === ROOM_MEMBER_CHANGED_PATH)
      return this.memberChanged(request);
    if (new URL(request.url).pathname === OWNER_ROWS_PATH) return this.grantOwnerRows(request);
    if (new URL(request.url).pathname === ROOM_RECORD_PATH) {
      const { bytes } = await request.json<{ bytes: number }>();
      return new Response(null, { status: (await this.records.take(bytes)) ? 204 : 429 });
    }

    if (new URL(request.url).pathname === JOIN_ATTEMPT_PATH) {
      const { limit, giveBack } = await request.json<JoinAttempt>();
      if (giveBack) await this.joinAttempts.giveBack(1);
      const counted = giveBack || (await this.joinAttempts.limitTo(limit).take(1));
      return new Response(null, { status: counted ? 204 : 429 });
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
    await this.savedUnlessPaused();
  }

  /** Keeps the event open for the save that follows it, but not for a pause of seconds. */
  private async savedUnlessPaused(): Promise<void> {
    if (!this.savedRows.pauseMs) await this.saves.settled();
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
    await this.savedUnlessPaused();
  }

  private parse(socket: WebSocket, userId: string, frame: ArrayBuffer): RoomOperation | null {
    try {
      const decoder = decoding.createDecoder(new Uint8Array(frame));
      const messageType = decoding.readVarUint(decoder);
      // Awareness is available to read-only collaborators.
      if (messageType === 1) return { kind: 'presence', userId, socket, frame };
      if (messageType === ROOM_SAVE_STATUS_MESSAGE) return { kind: 'receipt', userId, socket };
      if (messageType === ROOM_FILL_MESSAGE) {
        const [path, text] = decodeRoomFill(new Uint8Array(frame)) ?? [];
        return path === undefined || text === undefined
          ? null
          : { kind: 'fill', userId, socket, path, text };
      }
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
  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean
  ): Promise<void> {
    try {
      ws.close(...closeReply(code, reason));
    } catch {
      // Ignore already-closed sockets
    }
    await this.saveIfEmpty();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    try {
      if (this.isSocketOpen(ws)) {
        ws.close(1011, 'WebSocket error');
      }
    } catch {
      // Ignore already-closed sockets
    }
    await this.saveIfEmpty();
  }
}
