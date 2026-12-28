import type { Env } from '../middleware/auth.js';
import { isRuntimeRequest, isRuntimeSocket, RuntimeConnection } from './RuntimeConnection.js';
import { WorkspaceRoom as CollaborationRoom } from './WorkspaceRoom.js';

/**
 * The deployed class behind `WORKSPACE_ROOM`. An object named by a workspace ID is that
 * workspace's collaboration room. An object named `runtime:<workspace>:<user>` owns the
 * connection to that user's runtime. One object is never both. See ADR-016.
 */
export class WorkspaceRoom extends CollaborationRoom {
  private readonly runtime: RuntimeConnection;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.runtime = new RuntimeConnection(ctx, env as Env['Bindings']);
  }

  async fetch(request: Request): Promise<Response> {
    return isRuntimeRequest(request) ? this.runtime.fetch(request) : super.fetch(request);
  }

  async webSocketMessage(socket: WebSocket, message: ArrayBuffer | string): Promise<void> {
    if (isRuntimeSocket(socket)) return this.runtime.message(socket, message);
    return super.webSocketMessage(socket, message);
  }

  async webSocketClose(
    socket: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean
  ): Promise<void> {
    if (isRuntimeSocket(socket)) this.runtime.ended(socket, code, reason);
    else await super.webSocketClose(socket, code, reason, wasClean);
  }

  async webSocketError(socket: WebSocket, error: unknown): Promise<void> {
    if (isRuntimeSocket(socket)) this.runtime.ended(socket);
    else await super.webSocketError(socket, error);
  }
}
