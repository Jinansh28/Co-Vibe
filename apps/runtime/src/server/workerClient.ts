import {
  RuntimeRpcRequestSchema,
  type RuntimeGrant,
  type RuntimeRpcMethod,
  type RuntimeRpcRequest,
  type RuntimeRpcResponse,
} from '@co-vibe/protocol';
import { redactSecrets } from '@co-vibe/security';
import type { CheckRuntimeGrantAccess } from '../auth/tokenManager.js';

export type ConnectionState =
  'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

/** Why the client stopped for good. `refused` also covers a pairing that is not valid any more. */
export type StopReason = 'revoked' | 'expired' | 'replaced' | 'refused';

/** What the Worker says when it ends a connection for good. */
const FINAL_CLOSES: Record<string, StopReason> = {
  'Runtime access revoked': 'revoked',
  'Runtime pairing expired': 'expired',
  'Runtime connection replaced': 'replaced',
};

const STOP_MESSAGES: Record<StopReason, string> = {
  revoked:
    'Your access was revoked. You were removed from the project, or your role may not use a runtime any more. Ask the owner of the project for access, then pair again from the browser.',
  refused:
    'The Worker does not accept this pairing any more. Your access may have been revoked. Check in the browser that you can still open the project, then pair again.',
  expired: 'The pairing expired. Pair again from the browser.',
  replaced: 'A newer runtime of yours was paired with this workspace and is used instead.',
};

/** The text for the terminal. It holds nothing that came from the Worker. */
export const describeStop = (workspaceId: string, reason: StopReason): string =>
  `[Runtime Daemon] Disconnected from workspace ${workspaceId}. ${STOP_MESSAGES[reason]}`;

/** After this many heartbeats without any message from the Worker, the connection is dead. */
const MAX_UNANSWERED_HEARTBEATS = 3;

export interface WorkerClientOptions {
  workerUrl: string;
  token: string | (() => string | null);
  grant: Pick<RuntimeGrant, 'workspaceId' | 'exp'>;
  heartbeatIntervalMs?: number;
  /** The delay before each attempt. The last one repeats. A successful connection starts over. */
  reconnectBackoffMs?: number[];
  /** An attempt that has not opened by then has failed. Node may report nothing at all. */
  connectTimeoutMs?: number;
  /**
   * Asks whether the pairing is still accepted. A WebSocket does not tell why the Worker did not
   * accept it, so without this the client would repeat a refused pairing until it expires.
   */
  checkAccess?: CheckRuntimeGrantAccess;
  webSocketCtor?: typeof WebSocket;
}

export type StateChangeListener = (state: ConnectionState) => void;
export type MessageListener = (data: unknown) => void;
export type RpcHandler = (
  params: Record<string, unknown>,
  request: RuntimeRpcRequest
) => Promise<unknown> | unknown;

export class RpcHandlerError extends Error {
  public readonly code: string;
  public readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'RpcHandlerError';
    this.code = code;
    this.status = status;
  }
}

/** The WebSocket of Node.js takes headers. The browser type does not know them. */
type NodeWebSocketCtor = new (
  url: string,
  options?: { headers: Record<string, string> }
) => WebSocket;

export class WorkerClient {
  private workerUrl: string;
  private tokenProvider: string | (() => string | null);
  private grant: WorkerClientOptions['grant'];
  private heartbeatIntervalMs: number;
  private reconnectBackoffMs: number[];
  private connectTimeoutMs: number;
  private checkAccess: CheckRuntimeGrantAccess | undefined;
  private stopReason: StopReason | null = null;
  private checkingAccess = false;
  private WebSocketCtor: typeof WebSocket;

  private socket: WebSocket | null = null;
  private state: ConnectionState = 'disconnected';
  private reconnectAttempts: number = 0;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private unansweredHeartbeats = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | undefined;

  private stateListeners: Set<StateChangeListener> = new Set();
  private messageListeners: Set<MessageListener> = new Set();
  private rpcHandlers: Map<string, RpcHandler> = new Map();

  constructor(options: WorkerClientOptions) {
    this.workerUrl = options.workerUrl;
    this.tokenProvider = options.token;
    this.grant = options.grant;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15000;
    this.reconnectBackoffMs = options.reconnectBackoffMs ?? [1000, 2000, 5000];
    this.connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.checkAccess = options.checkAccess;
    this.WebSocketCtor = options.webSocketCtor || (globalThis as any).WebSocket;

    if (!this.WebSocketCtor) {
      throw new Error(
        'WebSocket implementation is missing. Provide webSocketCtor in WorkerClientOptions.'
      );
    }
  }

  public registerRpcHandler(method: RuntimeRpcMethod | string, handler: RpcHandler): void {
    this.rpcHandlers.set(method, handler);
  }

  public getState(): ConnectionState {
    return this.state;
  }

  /** Null unless the client itself stopped for good. */
  public getStopReason(): StopReason | null {
    return this.stopReason;
  }

  public onStateChange(listener: StateChangeListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  public onMessage(listener: MessageListener): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  public getToken(): string | null {
    if (typeof this.tokenProvider === 'function') {
      return this.tokenProvider();
    }
    return this.tokenProvider;
  }

  public connect(): void {
    if (this.grant.exp * 1000 <= Date.now()) {
      this.stop('expired');
      return;
    }
    // One connection or attempt at a time, or one timer that will start the next attempt.
    if (this.socket || this.reconnectTimer) return;

    if (this.state === 'closed') {
      // Re-opening from closed state
      this.reconnectAttempts = 0;
      this.stopReason = null;
    }

    const token = this.getToken();
    const targetUrl = new URL(this.workerUrl);
    // Node.js can send headers here, which a browser cannot. Addresses can end up in logs.
    targetUrl.searchParams.delete('token');
    const options = token ? { headers: { Authorization: `Bearer ${token}` } } : undefined;

    let socket: WebSocket;
    try {
      socket = new (this.WebSocketCtor as NodeWebSocketCtor)(targetUrl.toString(), options);
    } catch (err) {
      this.handleDisconnect();
      return;
    }

    this.socket = socket;
    let opened = false;
    /** The first sign of a loss ends this socket. Whatever it reports later has no effect. */
    const lost = () => {
      if (this.socket !== socket) return;
      this.handleDisconnect();
      if (!opened) void this.stopIfRevoked();
    };
    this.connectTimer = setTimeout(lost, this.connectTimeoutMs);

    socket.onopen = () => {
      if (this.socket !== socket) return;
      opened = true;
      clearTimeout(this.connectTimer);
      this.reconnectAttempts = 0;
      this.startHeartbeat();
      this.setState('connected');
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.socket !== socket) return;
      this.unansweredHeartbeats = 0;
      if (this.grant.exp * 1000 <= Date.now()) {
        this.stop('expired');
        return;
      }
      let data: unknown = event.data;
      if (typeof event.data === 'string') {
        try {
          data = JSON.parse(event.data);
        } catch (_e) {
          data = event.data;
        }
      }

      if (
        data &&
        typeof data === 'object' &&
        (data as Record<string, unknown>).type === 'rpc.request'
      ) {
        void this.handleRpcRequest(socket, data);
        return;
      }

      this.messageListeners.forEach((listener) => {
        try {
          listener(data);
        } catch (_err) {
          // Ignore listener execution errors
        }
      });
    };

    // Node 22 reports a failed attempt with `error` only, so this cannot wait for `close`.
    socket.onerror = lost;

    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      if (event?.code === 1008) this.stop(FINAL_CLOSES[event.reason] ?? 'refused');
      else lost();
    };

    // Last, because a listener may disconnect the client again.
    this.setState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');
  }

  public send(payload: unknown): void {
    if (this.state !== 'connected' || !this.socket) {
      throw new Error('Cannot send message: WebSocket is not connected');
    }

    const messageStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.socket.send(messageStr);
  }

  /** Ends the connection for good. The reason is known before the listeners hear about it. */
  private stop(reason: StopReason): void {
    this.stopReason = reason;
    this.disconnect();
  }

  public disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.releaseSocket();
    this.setState('closed');
  }

  public getBackoffDelay(): number {
    const idx = Math.min(this.reconnectAttempts, this.reconnectBackoffMs.length - 1);
    return this.reconnectBackoffMs[idx] ?? 5000;
  }

  private async handleRpcRequest(socket: WebSocket, raw: unknown): Promise<void> {
    const rawId =
      raw &&
      typeof raw === 'object' &&
      typeof (raw as Record<string, unknown>).requestId === 'string'
        ? ((raw as Record<string, unknown>).requestId as string)
        : 'unknown';

    const parsed = RuntimeRpcRequestSchema.safeParse(raw);
    if (!parsed.success) {
      this.sendRpcResponse(socket, {
        type: 'rpc.response',
        requestId: rawId,
        ok: false,
        error: {
          code: 'INVALID_RPC_REQUEST',
          message: parsed.error.issues[0]?.message || 'Invalid RPC request envelope',
          status: 400,
        },
      });
      return;
    }

    const req = parsed.data;
    if (req.workspaceId !== this.grant.workspaceId) {
      this.sendRpcResponse(socket, {
        type: 'rpc.response',
        requestId: req.requestId,
        ok: false,
        error: {
          code: 'WORKSPACE_MISMATCH',
          message: 'Runtime grant does not authorize this workspace',
          status: 403,
        },
      });
      return;
    }
    const handler = this.rpcHandlers.get(req.method);
    if (!handler) {
      this.sendRpcResponse(socket, {
        type: 'rpc.response',
        requestId: req.requestId,
        ok: false,
        error: {
          code: 'METHOD_NOT_FOUND',
          message: `No handler registered for method '${req.method}'`,
          status: 404,
        },
      });
      return;
    }

    try {
      const result = await handler(req.params, req);
      this.sendRpcResponse(socket, {
        type: 'rpc.response',
        requestId: req.requestId,
        ok: true,
        result,
      });
    } catch (err) {
      const code = err instanceof RpcHandlerError ? err.code : 'RPC_EXECUTION_ERROR';
      const status = err instanceof RpcHandlerError ? err.status : 502;
      const rawMessage = err instanceof Error ? err.message : String(err);
      this.sendRpcResponse(socket, {
        type: 'rpc.response',
        requestId: req.requestId,
        ok: false,
        error: {
          code,
          message: redactSecrets(rawMessage),
          status,
        },
      });
    }
  }

  private sendRpcResponse(socket: WebSocket, response: RuntimeRpcResponse): void {
    if (
      this.state === 'connected' &&
      this.socket === socket &&
      Date.now() < this.grant.exp * 1000
    ) {
      try {
        socket.send(JSON.stringify(response));
      } catch {
        // Ignore send errors if socket closed mid-execution
      }
    }
  }

  /** Ends the current socket and its timers. It can report nothing to this client afterwards. */
  private releaseSocket(): void {
    this.stopHeartbeat();
    clearTimeout(this.connectTimer);
    const socket = this.socket;
    if (!socket) return;
    this.socket = null;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close();
    } catch {
      // The socket may already be closed.
    }
  }

  /** Plans the next attempt. It restores the connection only, and never repeats an operation. */
  private handleDisconnect(): void {
    this.releaseSocket();
    const delay = this.getBackoffDelay();
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.setState('reconnecting');
  }

  /** Stops the client if the Worker refuses its pairing. Attempts continue during the check. */
  private async stopIfRevoked(): Promise<void> {
    if (!this.checkAccess || this.checkingAccess) return;
    this.checkingAccess = true;
    const access = await this.checkAccess().catch(() => 'unavailable' as const);
    this.checkingAccess = false;
    if (access === 'revoked' && this.state === 'reconnecting') this.stop('refused');
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.unansweredHeartbeats = 0;
    this.heartbeatTimer = setInterval(() => {
      if (this.grant.exp * 1000 <= Date.now()) {
        this.stop('expired');
        return;
      }
      if (this.unansweredHeartbeats >= MAX_UNANSWERED_HEARTBEATS) {
        // A lost network can leave a socket open without any event, so silence counts as a loss.
        this.handleDisconnect();
        return;
      }
      if (this.state === 'connected' && this.socket) {
        this.unansweredHeartbeats++;
        try {
          this.send({
            id: `ping-${Date.now()}`,
            type: 'ping',
            timestamp: Date.now(),
          });
        } catch (_e) {
          // If sending fails, handleDisconnect will clean up
        }
      }
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private setState(newState: ConnectionState): void {
    if (this.state !== newState) {
      this.state = newState;
      this.stateListeners.forEach((listener) => {
        try {
          listener(newState);
        } catch (_err) {
          // Ignore listener execution errors
        }
      });
    }
  }
}
