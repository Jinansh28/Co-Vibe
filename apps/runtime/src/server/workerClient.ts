import {
  RuntimeRpcRequestSchema,
  type RuntimeGrant,
  type RuntimeRpcMethod,
  type RuntimeRpcRequest,
  type RuntimeRpcResponse,
} from '@co-vibe/protocol';
import { redactSecrets } from '@co-vibe/security';

export type ConnectionState =
  'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

/** After this many heartbeats without any message from the Worker, the connection is dead. */
const MAX_UNANSWERED_HEARTBEATS = 3;

export interface WorkerClientOptions {
  workerUrl: string;
  token: string | (() => string | null);
  grant: Pick<RuntimeGrant, 'workspaceId' | 'exp'>;
  heartbeatIntervalMs?: number;
  reconnectBackoffMs?: number[];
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

export class WorkerClient {
  private workerUrl: string;
  private tokenProvider: string | (() => string | null);
  private grant: WorkerClientOptions['grant'];
  private heartbeatIntervalMs: number;
  private reconnectBackoffMs: number[];
  private WebSocketCtor: typeof WebSocket;

  private socket: WebSocket | null = null;
  private state: ConnectionState = 'disconnected';
  private reconnectAttempts: number = 0;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private unansweredHeartbeats = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private stateListeners: Set<StateChangeListener> = new Set();
  private messageListeners: Set<MessageListener> = new Set();
  private rpcHandlers: Map<string, RpcHandler> = new Map();

  constructor(options: WorkerClientOptions) {
    this.workerUrl = options.workerUrl;
    this.tokenProvider = options.token;
    this.grant = options.grant;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 15000;
    this.reconnectBackoffMs = options.reconnectBackoffMs ?? [1000, 2000, 5000];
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
      this.disconnect();
      return;
    }
    if (
      this.state === 'connected' ||
      this.state === 'connecting' ||
      (this.state === 'reconnecting' && this.reconnectTimer !== null)
    ) {
      return;
    }

    if (this.state === 'closed') {
      // Re-opening from closed state
      this.reconnectAttempts = 0;
    }

    const token = this.getToken();
    const targetUrl = new URL(this.workerUrl);
    if (token) targetUrl.searchParams.set('token', token);
    else targetUrl.searchParams.delete('token');

    const newState: ConnectionState = this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting';
    this.setState(newState);

    try {
      this.socket = new this.WebSocketCtor(targetUrl.toString());
    } catch (err) {
      this.handleDisconnect();
      return;
    }

    const socket = this.socket;
    socket.onopen = () => {
      this.reconnectAttempts = 0;
      this.setState('connected');
      this.startHeartbeat();
    };

    socket.onmessage = (event: MessageEvent) => {
      if (this.socket !== socket) return;
      this.unansweredHeartbeats = 0;
      if (this.grant.exp * 1000 <= Date.now()) {
        this.disconnect();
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

    socket.onerror = () => {
      // socket.onclose will trigger reconnection logic
    };

    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      if (event?.code === 1008) this.disconnect();
      else this.handleDisconnect();
    };
  }

  public send(payload: unknown): void {
    if (this.state !== 'connected' || !this.socket) {
      throw new Error('Cannot send message: WebSocket is not connected');
    }

    const messageStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.socket.send(messageStr);
  }

  public disconnect(): void {
    this.setState('closed');
    this.stopHeartbeat();

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close();
      } catch (_e) {
        // Socket already closed or errored
      }
    }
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

  private handleDisconnect(): void {
    this.stopHeartbeat();
    this.socket = null;

    if (this.state === 'closed') {
      return;
    }

    const delay = this.getBackoffDelay();
    this.reconnectAttempts++;
    this.setState('reconnecting');

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.state !== 'closed') {
        this.connect();
      }
    }, delay);
  }

  /** A lost network can leave a socket open without any event, so silence counts as a loss. */
  private abandonSocket(): void {
    const socket = this.socket;
    this.handleDisconnect();
    try {
      socket?.close();
    } catch {
      // The socket may already be closed.
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.unansweredHeartbeats = 0;
    this.heartbeatTimer = setInterval(() => {
      if (this.grant.exp * 1000 <= Date.now()) {
        this.disconnect();
        return;
      }
      if (this.unansweredHeartbeats >= MAX_UNANSWERED_HEARTBEATS) {
        this.abandonSocket();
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
