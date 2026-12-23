import {
  RuntimeGrantSchema,
  RuntimeRpcRequestSchema,
  RuntimeRpcResponseSchema,
  type RuntimeGrant,
  type RuntimeRpcMethod,
  type RuntimeRpcResponse,
} from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import { runtimeGrantHasWriteAccess } from '../routes/runtimePairing.js';

/** The grant that the Worker verified. It never contains the token. */
export const RUNTIME_GRANT_HEADER = 'X-Co-Vibe-Runtime-Grant';
const PATH = '/internal/runtime-connection';
export const RUNTIME_CONNECT_URL = `https://runtime${PATH}/connect`;
export const RUNTIME_CALL_URL = `https://runtime${PATH}/call`;

/** The runtime sends a heartbeat every 15 seconds. Three missed ones mean that it is gone. */
export const RUNTIME_STALE_AFTER_MS = 50_000;
const WS_READY_STATE_OPEN = 1;
/** The runtime treats this code as final and stops reconnecting. */
const FINAL_CLOSE = 1008;
/** WebSocket "Try Again Later". The runtime keeps its pairing and reconnects. */
const RETRY_CLOSE = 1013;
/** Codes that a WebSocket reports but that must not be sent. */
const RESERVED_CLOSE_CODES = [1005, 1006, 1015];

export interface RuntimeCall {
  workspaceId: string;
  userId: string;
  method: RuntimeRpcMethod;
  params: Record<string, unknown>;
  timeoutMs: number;
}

/** What is known about a call. Only `offline` means that the runtime never received it. */
export type RuntimeCallOutcome =
  | { outcome: 'answered'; response: RuntimeRpcResponse }
  | { outcome: 'offline' | 'disconnected' | 'timeout' };

/** Stored with the socket, so it survives hibernation. */
interface RuntimeSocketState {
  kind: 'runtime';
  grant: RuntimeGrant;
  lastSeenAt: number;
}

interface PendingCall {
  socket: WebSocket;
  settle: (outcome: RuntimeCallOutcome) => void;
}

function readState(socket: WebSocket): RuntimeSocketState | null {
  const value = socket.deserializeAttachment() as Partial<RuntimeSocketState> | null | undefined;
  return value?.kind === 'runtime' && value.grant ? (value as RuntimeSocketState) : null;
}

export const isRuntimeRequest = (request: Request) =>
  new URL(request.url).pathname.startsWith(PATH + '/');
export const isRuntimeSocket = (socket: WebSocket) => readState(socket) !== null;

/**
 * Owns the connection to one user's runtime in one workspace. The open socket is the only
 * record of a registration, so there is nothing to clean up after a crash. See ADR-016.
 */
export class RuntimeConnection {
  private readonly calls = new Map<string, PendingCall>();
  /** Sockets this object closed. Messages still in flight from them are ignored. */
  private readonly closed = new WeakSet<WebSocket>();

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env['Bindings']
  ) {}

  /** Only the Worker can reach this object, and it has already authorized the caller. */
  async fetch(request: Request): Promise<Response> {
    if (request.url === RUNTIME_CONNECT_URL) return this.connect(request);
    if (request.url === RUNTIME_CALL_URL && request.method === 'POST')
      return Response.json(await this.call(await request.json<RuntimeCall>()));
    return new Response('Not found', { status: 404 });
  }

  private openSockets() {
    const open: Array<RuntimeSocketState & { socket: WebSocket }> = [];
    for (const socket of this.ctx.getWebSockets()) {
      const state = readState(socket);
      if (!state || this.closed.has(socket) || socket.readyState !== WS_READY_STATE_OPEN) continue;
      open.push({ socket, ...state });
    }
    return open;
  }

  /** The connected runtime. An expired or silent connection is closed here and not returned. */
  private current() {
    const now = Date.now();
    return this.openSockets().find(({ socket, grant, lastSeenAt }) => {
      if (grant.exp * 1000 <= now) this.drop(socket, FINAL_CLOSE, 'Runtime pairing expired');
      else if (now - lastSeenAt > RUNTIME_STALE_AFTER_MS)
        this.drop(socket, RETRY_CLOSE, 'Runtime stopped responding');
      else return true;
      return false;
    });
  }

  /** Ends a connection. Calls that it already received have an unknown result. */
  private drop(socket: WebSocket, code: number, reason: string): void {
    this.closed.add(socket);
    try {
      socket.close(code, reason);
    } catch {
      // The socket may already be closed.
    }
    for (const call of [...this.calls.values()])
      if (call.socket === socket) call.settle({ outcome: 'disconnected' });
  }

  private connect(request: Request): Response {
    if (request.headers.get('Upgrade') !== 'websocket')
      return new Response('Expected Upgrade: websocket', { status: 426 });
    const grant = RuntimeGrantSchema.parse(JSON.parse(request.headers.get(RUNTIME_GRANT_HEADER)!));

    const active = this.current();
    if (
      active &&
      (active.grant.workspaceId !== grant.workspaceId || active.grant.userId !== grant.userId)
    )
      return new Response('Wrong runtime connection', { status: 403 });

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      kind: 'runtime',
      grant,
      lastSeenAt: Date.now(),
    } satisfies RuntimeSocketState);

    // The person paired another runtime after this one. The older one must not take over again.
    if (active && active.grant.iat > grant.iat)
      this.drop(server, FINAL_CLOSE, 'Runtime connection replaced');
    else if (active) this.drop(active.socket, FINAL_CLOSE, 'Runtime connection replaced');
    return new Response(null, { status: 101, webSocket: client });
  }

  private call({
    workspaceId,
    userId,
    method,
    params,
    timeoutMs,
  }: RuntimeCall): Promise<RuntimeCallOutcome> | RuntimeCallOutcome {
    const active = this.current();
    if (active?.grant.workspaceId !== workspaceId || active.grant.userId !== userId)
      return { outcome: 'offline' };
    const { socket } = active;
    const requestId = crypto.randomUUID();
    const message = JSON.stringify(
      RuntimeRpcRequestSchema.parse({ type: 'rpc.request', requestId, method, workspaceId, params })
    );
    try {
      socket.send(message);
    } catch (error) {
      console.error('[runtime] Request could not be sent', {
        method,
        error: error instanceof Error ? error.message : 'Unknown WebSocket error',
      });
      this.drop(socket, RETRY_CLOSE, 'Runtime connection failed');
      return { outcome: 'offline' };
    }
    return new Promise((resolve) => {
      const settle = (outcome: RuntimeCallOutcome) => {
        clearTimeout(timer);
        this.calls.delete(requestId);
        resolve(outcome);
      };
      const timer = setTimeout(() => settle({ outcome: 'timeout' }), timeoutMs);
      this.calls.set(requestId, { socket, settle });
    });
  }

  async message(socket: WebSocket, raw: ArrayBuffer | string): Promise<void> {
    const state = readState(socket);
    if (!state || this.closed.has(socket)) return;
    if (state.grant.exp * 1000 <= Date.now())
      return this.drop(socket, FINAL_CLOSE, 'Runtime pairing expired');

    let message: { type?: unknown; id?: unknown } | null;
    try {
      message = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    socket.serializeAttachment({ ...state, lastSeenAt: Date.now() } satisfies RuntimeSocketState);
    if (message?.type === 'ping') return this.heartbeat(socket, state.grant, message.id);

    const response = RuntimeRpcResponseSchema.safeParse(message);
    if (!response.success) return;
    const call = this.calls.get(response.data.requestId);
    if (call?.socket === socket) call.settle({ outcome: 'answered', response: response.data });
  }

  private async heartbeat(socket: WebSocket, grant: RuntimeGrant, replyTo: unknown) {
    let allowed: boolean;
    try {
      allowed = await runtimeGrantHasWriteAccess(grant, this.env);
    } catch {
      return this.drop(socket, RETRY_CLOSE, 'Runtime authorization unavailable');
    }
    if (!allowed) return this.drop(socket, FINAL_CLOSE, 'Runtime access revoked');
    if (this.closed.has(socket)) return;
    try {
      socket.send(JSON.stringify({ type: 'pong', timestamp: Date.now(), replyTo }));
    } catch {
      this.drop(socket, RETRY_CLOSE, 'Runtime connection failed');
    }
  }

  /** The runtime closed the connection, or it was lost. */
  ended(socket: WebSocket, code = 1011, reason = 'WebSocket error'): void {
    if (RESERVED_CLOSE_CODES.includes(code)) this.drop(socket, 1000, '');
    else this.drop(socket, code, reason);
  }
}
