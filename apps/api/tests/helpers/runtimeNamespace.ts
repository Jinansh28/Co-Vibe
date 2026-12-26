import { RUNTIME_GRANT_TTL_SECONDS } from '@co-vibe/protocol';
import type { Env } from '../../src/middleware/auth.js';
import { connectRuntime } from '../../src/services/runtimeBridge.js';
import { createRoomNamespace, installWorkerSockets } from './supabaseStub.js';

export interface ReceivedRequest {
  type: string;
  requestId: string;
  method: string;
  workspaceId: string;
  params: Record<string, any>;
}

/**
 * Runtimes connected through the deployed object class. The sockets and the storage are fakes,
 * so this checks the code and its rules, not Cloudflare. Call `vi.unstubAllGlobals()` after it.
 */
export function createRuntimeNamespace(extra: Partial<Env['Bindings']> = {}) {
  const sockets = installWorkerSockets();
  const env: Env['Bindings'] = { ...extra };
  const { binding, rooms } = createRoomNamespace(() => env);
  env.WORKSPACE_ROOM = binding;

  async function connect(
    owner: { workspaceId: string; userId: string; runtimeId?: string; iat?: number; exp?: number },
    /** Returns the result for a request, or throws `{ code, message, status }`. */
    respond?: (request: ReceivedRequest) => unknown
  ) {
    const iat = owner.iat ?? Math.floor(Date.now() / 1000);
    const response = await connectRuntime(env, {
      iss: 'co-vibe-worker',
      aud: 'co-vibe-runtime-bridge',
      sub: owner.runtimeId ?? 'rt-test',
      userId: owner.userId,
      role: 'runtime',
      workspaceId: owner.workspaceId,
      iat,
      exp: owner.exp ?? iat + RUNTIME_GRANT_TTL_SECONDS,
    });
    const socket = sockets[sockets.length - 1];
    const received: ReceivedRequest[] = [];
    const send = (message: object) => socket.emit('message', { data: JSON.stringify(message) });
    const answer = (requestId: string, result: unknown) =>
      send({ type: 'rpc.response', requestId, ok: true, result });
    socket.onSend = (data) => {
      const request = JSON.parse(data as string) as ReceivedRequest;
      if (request.type !== 'rpc.request') return;
      received.push(request);
      if (!respond) return;
      queueMicrotask(() => {
        try {
          void answer(request.requestId, respond(request));
        } catch (error) {
          const { code = 'FIXTURE', message = 'Failed', status = 502 } = error as any;
          const { requestId } = request;
          void send({
            type: 'rpc.response',
            requestId,
            ok: false,
            error: { code, message, status },
          });
        }
      });
    };
    return {
      response,
      socket,
      received,
      send,
      answer,
      ping: (id = 'ping-1') => send({ type: 'ping', id }),
      disconnect: (code = 1000) => socket.emit('close', { code, reason: '' }),
    };
  }
  return { env, rooms, connect };
}
