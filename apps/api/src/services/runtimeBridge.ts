import type { RuntimeGrant, RuntimeRpcMethod } from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import { roomObject } from './roomObject.js';
import {
  RUNTIME_CALL_URL,
  RUNTIME_CONNECT_URL,
  RUNTIME_GRANT_HEADER,
  type RuntimeCall,
  type RuntimeCallOutcome,
} from '../durable-objects/RuntimeConnection.js';

const DEFAULT_TIMEOUT_MS = 15_000;
/** The object reports a timeout itself. This limit applies only if the object does not answer. */
const OWNER_GRACE_MS = 5_000;
/** These only read. Everything else may have changed files before the connection was lost. */
const READ_ONLY_METHODS: readonly RuntimeRpcMethod[] = ['git.status', 'git.diff', 'agent.status'];
const MAY_HAVE_RUN = 'It may still have finished. Check the result before you repeat it.';

/** The request never reached a runtime. */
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

  constructor(method: RuntimeRpcMethod, timeoutMs: number) {
    const late = `The runtime did not answer within ${Math.round(timeoutMs / 1000)} seconds.`;
    super(READ_ONLY_METHODS.includes(method) ? late : `${late} ${MAY_HAVE_RUN}`);
    this.name = 'RuntimeTimeoutError';
  }
}

/** The connection ended after the request was sent, so nobody knows whether it ran. */
export class RuntimeDisconnectedError extends Error {
  public readonly status: 503 | 504;
  public readonly code: 'RUNTIME_DISCONNECTED' | 'RUNTIME_OUTCOME_UNKNOWN';

  constructor(method: RuntimeRpcMethod) {
    const readOnly = READ_ONLY_METHODS.includes(method);
    const lost = 'The connection to the runtime was lost before it answered.';
    super(readOnly ? lost : `${lost} ${MAY_HAVE_RUN}`);
    this.name = 'RuntimeDisconnectedError';
    this.status = readOnly ? 503 : 504;
    this.code = readOnly ? 'RUNTIME_DISCONNECTED' : 'RUNTIME_OUTCOME_UNKNOWN';
  }
}

/** The runtime answered that the request failed. */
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

/** The answer for a request that got no result from the runtime. Null for any other error. */
export function runtimeUnavailable(error: unknown) {
  if (
    error instanceof RuntimeOfflineError ||
    error instanceof RuntimeTimeoutError ||
    error instanceof RuntimeDisconnectedError
  )
    return {
      status: error.status,
      body: {
        error: error.status === 503 ? 'Service Unavailable' : 'Gateway Timeout',
        code: error.code,
        message: error.message,
      },
    };
  return null;
}

/**
 * The object that owns this user's runtime connection in this workspace. Both values must be
 * verified by the caller. Another user or workspace always has a different object.
 */
function connectionOwner(
  env: Env['Bindings'] | undefined,
  { workspaceId, userId }: { workspaceId: string; userId: string }
) {
  const namespace = env?.WORKSPACE_ROOM;
  if (!namespace) {
    console.error('[runtime] WORKSPACE_ROOM is not bound');
    throw new RuntimeOfflineError(workspaceId);
  }
  // A failed stub stays broken, so each request gets its own.
  return roomObject(namespace, `runtime:${workspaceId}:${userId}`, env);
}

/** Hands the runtime's WebSocket to its owner. The grant must already be verified. */
export function connectRuntime(env: Env['Bindings'], grant: RuntimeGrant): Promise<Response> {
  return connectionOwner(env, grant).fetch(
    new Request(RUNTIME_CONNECT_URL, {
      headers: { Upgrade: 'websocket', [RUNTIME_GRANT_HEADER]: JSON.stringify(grant) },
    })
  );
}

/** Sends one request to the user's own runtime. It is sent at most once, never repeated. */
export async function sendRuntimeRpc<TResult = unknown>(
  env: Env['Bindings'] | undefined,
  workspaceId: string,
  userId: string,
  method: RuntimeRpcMethod,
  params: Record<string, unknown> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<TResult> {
  const owner = connectionOwner(env, { workspaceId, userId });
  let result: RuntimeCallOutcome;
  try {
    const response = await owner.fetch(
      new Request(RUNTIME_CALL_URL, {
        method: 'POST',
        body: JSON.stringify({
          workspaceId,
          userId,
          method,
          params,
          timeoutMs,
        } satisfies RuntimeCall),
        signal: AbortSignal.timeout(timeoutMs + OWNER_GRACE_MS),
      })
    );
    if (!response.ok) throw new Error(`Runtime connection owner returned HTTP ${response.status}`);
    result = await response.json<RuntimeCallOutcome>();
  } catch (error) {
    // The object may have sent the request before it failed.
    console.error('[runtime] Connection owner failed', {
      method,
      error: error instanceof Error ? error.message : String(error),
    });
    throw new RuntimeDisconnectedError(method);
  }

  if (result.outcome !== 'answered') {
    if (result.outcome === 'offline') throw new RuntimeOfflineError(workspaceId);
    if (result.outcome === 'timeout') throw new RuntimeTimeoutError(method, timeoutMs);
    throw new RuntimeDisconnectedError(method);
  }
  const { ok, result: value, error } = result.response;
  if (ok) return value as TResult;
  throw new RuntimeRpcRemoteError(
    error?.code || 'RUNTIME_RPC_ERROR',
    error?.message || 'Runtime RPC execution failed',
    error?.status ?? 502
  );
}
