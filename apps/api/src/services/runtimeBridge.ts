import {
  RuntimeRpcRequestSchema,
  RuntimeRpcResponseSchema,
  type RuntimeRpcMethod,
} from '@co-vibe/protocol';

export interface RuntimeSocketLike {
  send(data: string): void;
  close?: (code?: number, reason?: string) => void;
}

export class RuntimeOfflineError extends Error {
  public readonly status = 503;
  public readonly code = 'RUNTIME_OFFLINE';

  constructor(workspaceId: string) {
    super(`Runtime daemon offline for workspace ${workspaceId}`);
    this.name = 'RuntimeOfflineError';
  }
}

export class RuntimeTimeoutError extends Error {
  public readonly status = 504;
  public readonly code = 'RUNTIME_TIMEOUT';

  constructor(method: string, timeoutMs: number) {
    super(`Runtime RPC '${method}' timed out after ${timeoutMs}ms`);
    this.name = 'RuntimeTimeoutError';
  }
}

export class RuntimeRpcRemoteError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = 'RuntimeRpcRemoteError';
    this.code = code;
    this.status = status;
  }
}

interface ConnectionRecord {
  runtimeId: string;
  workspaceId: string;
  /** Verified owner of the runtime. Only this user's requests may reach it. */
  userId: string;
  expiresAt: number;
  socket: RuntimeSocketLike;
}

interface ActiveConnection extends ConnectionRecord {
  cleanup: () => void;
}

interface PendingRpc {
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  timer: ReturnType<typeof setTimeout>;
  workspaceId: string;
  userId: string;
  socket: RuntimeSocketLike;
}

const ownerKey = (workspaceId: string, userId: string) => `${workspaceId}\n${userId}`;

/**
 * Each member has their own runtime. One member's runtime never replaces another's, and a request
 * without a runtime of its own fails instead of running on another member's computer.
 */
class RuntimeBridge {
  private byOwner = new Map<string, ActiveConnection>();
  private pending = new Map<string, PendingRpc>();

  public registerConnection(record: ConnectionRecord): () => void {
    const key = ownerKey(record.workspaceId, record.userId);
    const cleanup = () => {
      if (this.byOwner.get(key)?.socket === record.socket) {
        this.byOwner.delete(key);
      }

      for (const [reqId, entry] of this.pending.entries()) {
        if (entry.socket === record.socket) {
          clearTimeout(entry.timer);
          this.pending.delete(reqId);
          entry.reject(new RuntimeOfflineError(entry.workspaceId));
        }
      }
    };
    const previous = this.byOwner.get(key);
    if (previous) {
      previous.cleanup();
      try {
        previous.socket.close?.(1008, 'Runtime connection replaced');
      } catch {
        // The old socket may already be closed.
      }
    }
    this.byOwner.set(key, { ...record, cleanup });
    return cleanup;
  }

  private getConnection(workspaceId: string, userId: string): ActiveConnection | undefined {
    const connection = this.byOwner.get(ownerKey(workspaceId, userId));
    if (connection && connection.expiresAt <= Date.now()) {
      connection.cleanup();
      return undefined;
    }
    return connection;
  }

  public hasConnection(workspaceId: string, userId: string): boolean {
    return Boolean(this.getConnection(workspaceId, userId));
  }

  public handleIncomingMessage(sender: RuntimeSocketLike, raw: unknown): boolean {
    let msg: unknown = raw;
    if (typeof raw === 'string') {
      try {
        msg = JSON.parse(raw);
      } catch {
        return false;
      }
    }

    const parsed = RuntimeRpcResponseSchema.safeParse(msg);
    if (!parsed.success) {
      return false;
    }

    const pendingEntry = this.pending.get(parsed.data.requestId);
    if (
      !pendingEntry ||
      pendingEntry.socket !== sender ||
      this.getConnection(pendingEntry.workspaceId, pendingEntry.userId)?.socket !== sender
    ) {
      return false;
    }

    clearTimeout(pendingEntry.timer);
    this.pending.delete(parsed.data.requestId);

    if (parsed.data.ok) {
      pendingEntry.resolve(parsed.data.result);
    } else {
      const err = parsed.data.error;
      pendingEntry.reject(
        new RuntimeRpcRemoteError(
          err?.code || 'RUNTIME_RPC_ERROR',
          err?.message || 'Runtime RPC execution failed',
          err?.status ?? 502
        )
      );
    }
    return true;
  }

  public sendRpc<TResult = unknown>(
    workspaceId: string,
    userId: string,
    method: RuntimeRpcMethod,
    params: Record<string, unknown> = {},
    timeoutMs = 15000
  ): Promise<TResult> {
    const conn = this.getConnection(workspaceId, userId);
    if (!conn) {
      return Promise.reject(new RuntimeOfflineError(workspaceId));
    }

    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `rpc-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    const request = RuntimeRpcRequestSchema.parse({
      type: 'rpc.request',
      requestId,
      method,
      workspaceId,
      params,
    });

    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new RuntimeTimeoutError(method, timeoutMs));
      }, timeoutMs);

      this.pending.set(requestId, {
        resolve,
        reject,
        timer,
        workspaceId,
        userId,
        socket: conn.socket,
      });

      try {
        conn.socket.send(JSON.stringify(request));
      } catch (error) {
        console.error('[runtime] RPC send failed', {
          workspaceId,
          error: error instanceof Error ? error.message : 'Unknown WebSocket error',
        });
        conn.cleanup();
      }
    });
  }

  public reset(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new RuntimeOfflineError(entry.workspaceId));
    }
    this.pending.clear();
    this.byOwner.clear();
  }
}

export const runtimeBridge = new RuntimeBridge();

export function sendRuntimeRpc<TResult = unknown>(
  workspaceId: string,
  userId: string,
  method: RuntimeRpcMethod,
  params: Record<string, unknown> = {},
  timeoutMs = 15000
): Promise<TResult> {
  return runtimeBridge.sendRpc<TResult>(workspaceId, userId, method, params, timeoutMs);
}
