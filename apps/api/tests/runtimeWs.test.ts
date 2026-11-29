import { describe, it, expect, beforeEach } from 'vitest';
import { sign } from 'hono/jwt';
import app from '../src/index.js';
import {
  runtimeBridge,
  RuntimeOfflineError,
  RuntimeTimeoutError,
  sendRuntimeRpc,
} from '../src/services/runtimeBridge.js';

const SECRET = 'dev-secret-key-change-in-prod';

describe('Worker Runtime WebSocket Route (/ws/runtime)', () => {
  beforeEach(() => {
    runtimeBridge.reset();
  });
  it('returns 401 Unauthorized when no token is provided', async () => {
    const res = await app.request('/ws/runtime');
    expect(res.status).toBe(401);

    const body = (await res.json()) as Record<string, any>;
    expect(body.error).toBe('Unauthorized');
    expect(body.message).toBe('Missing runtime authentication token');
  });

  it('returns 401 Unauthorized when invalid token is provided', async () => {
    const res = await app.request('/ws/runtime?token=invalid.jwt.token');
    expect(res.status).toBe(401);

    const body = (await res.json()) as Record<string, any>;
    expect(body.error).toBe('Unauthorized');
    expect(body.message).toBe('Invalid or expired runtime token');
  });

  it('accepts valid runtime token passed as query parameter', async () => {
    const payload = {
      sub: 'runtime-node-01',
      role: 'runtime',
      workspaceId: 'ws-789',
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    const token = await sign(payload, SECRET, 'HS256');

    const res = await app.request(`/ws/runtime?token=${token}`);
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, any>;
    expect(body.status).toBe('connected');
    expect(body.runtimeId).toBe('runtime-node-01');
    expect(body.workspaceId).toBe('ws-789');
  });

  it('accepts valid runtime token passed via Authorization Bearer header', async () => {
    const payload = {
      sub: 'runtime-node-02',
      role: 'runtime',
      workspaceId: 'ws-101',
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    const token = await sign(payload, SECRET, 'HS256');

    const res = await app.request('/ws/runtime', {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, any>;
    expect(body.status).toBe('connected');
    expect(body.runtimeId).toBe('runtime-node-02');
  });

  it('accepts valid runtime token passed via Sec-WebSocket-Protocol header', async () => {
    const payload = {
      sub: 'runtime-node-03',
      role: 'runtime',
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    const token = await sign(payload, SECRET, 'HS256');

    const res = await app.request('/ws/runtime', {
      headers: {
        'Sec-WebSocket-Protocol': `bearer.${token}`,
      },
    });
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, any>;
    expect(body.status).toBe('connected');
    expect(body.runtimeId).toBe('runtime-node-03');
  });

  it('fails closed (500) in production when RUNTIME_JWT_SECRET and SUPABASE_JWT_SECRET are unset', async () => {
    const token = await sign(
      { sub: 'runtime-node-04', exp: Math.floor(Date.now() / 1000) + 3600 },
      SECRET,
      'HS256'
    );
    const res = await app.request(`/ws/runtime?token=${token}`, {}, {
      ENVIRONMENT: 'production',
    } as any);
    expect(res.status).toBe(500);
    const body = (await res.json()) as Record<string, any>;
    expect(body.error).toBe('Internal Server Error');
  });

  it('fails closed (500) in production when RUNTIME_JWT_SECRET is set to dev fallback secret', async () => {
    const token = await sign(
      { sub: 'runtime-node-05', exp: Math.floor(Date.now() / 1000) + 3600 },
      SECRET,
      'HS256'
    );
    const res = await app.request(`/ws/runtime?token=${token}`, {}, {
      ENVIRONMENT: 'production',
      RUNTIME_JWT_SECRET: SECRET,
    } as any);
    expect(res.status).toBe(500);
  });

  it('accepts valid token signed with RUNTIME_JWT_SECRET in production', async () => {
    const runtimeSecret = 'prod-runtime-secret-xyz';
    const token = await sign(
      { sub: 'runtime-prod-01', workspaceId: 'ws-prod', exp: Math.floor(Date.now() / 1000) + 3600 },
      runtimeSecret,
      'HS256'
    );
    const res = await app.request(`/ws/runtime?token=${token}`, {}, {
      ENVIRONMENT: 'production',
      RUNTIME_JWT_SECRET: runtimeSecret,
    } as any);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.runtimeId).toBe('runtime-prod-01');
  });

  it('routes RPC request/response correlation, handles timeouts, offline errors, and close cleanup', async () => {
    await expect(sendRuntimeRpc('ws-offline', 'git.status', {})).rejects.toThrow(
      RuntimeOfflineError
    );

    const sentPayloads: string[] = [];
    const fakeSocket = {
      send: (data: string) => {
        sentPayloads.push(data);
      },
    };

    const cleanup = runtimeBridge.registerConnection({
      runtimeId: 'rt-rpc-1',
      workspaceId: 'ws-rpc-1',
      socket: fakeSocket,
    });

    expect(runtimeBridge.hasConnection('ws-rpc-1')).toBe(true);

    // Correlated RPC response
    const rpcPromise = sendRuntimeRpc('ws-rpc-1', 'git.status', {}, 5000);
    expect(sentPayloads).toHaveLength(1);
    const reqPayload = JSON.parse(sentPayloads[0]);
    expect(reqPayload.type).toBe('rpc.request');
    expect(reqPayload.method).toBe('git.status');
    expect(reqPayload.workspaceId).toBe('ws-rpc-1');

    runtimeBridge.handleIncomingMessage({
      type: 'rpc.response',
      requestId: reqPayload.requestId,
      ok: true,
      result: { staged: ['a.ts'], modified: [], untracked: [] },
    });

    await expect(rpcPromise).resolves.toEqual({
      staged: ['a.ts'],
      modified: [],
      untracked: [],
    });

    // Timeout case
    const timeoutPromise = sendRuntimeRpc('ws-rpc-1', 'git.diff', {}, 25);
    await expect(timeoutPromise).rejects.toThrow(RuntimeTimeoutError);

    // Cleanup rejects pending RPCs and marks runtime offline
    const pendingOnClose = sendRuntimeRpc('ws-rpc-1', 'git.status', {}, 5000);
    cleanup();
    expect(runtimeBridge.hasConnection('ws-rpc-1')).toBe(false);
    await expect(pendingOnClose).rejects.toThrow(RuntimeOfflineError);
  });

  it('upgrades GET /ws/runtime with WebSocketPair, handles ping/pong, binary/JSON RPC, and close cleanup', async () => {
    const OriginalResponse = globalThis.Response;
    const listeners = new Map<string, Array<(event: any) => void>>();
    const sentMessages: string[] = [];

    class FakeWebSocket {
      accept() {}
      send(msg: string) {
        sentMessages.push(msg);
      }
      addEventListener(type: string, cb: (event: any) => void) {
        const list = listeners.get(type) ?? [];
        list.push(cb);
        listeners.set(type, list);
      }
    }

    (globalThis as any).WebSocketPair = class {
      0 = new FakeWebSocket();
      1 = new FakeWebSocket();
    };
    (globalThis as any).Response = class extends OriginalResponse {
      readonly status: number;
      readonly webSocket: WebSocket | null;
      constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: WebSocket | null }) {
        const status = init?.status === 101 ? 200 : init?.status;
        super(body, { ...init, status });
        this.status = init?.status ?? 200;
        this.webSocket = init?.webSocket ?? null;
      }
    };

    try {
      const token = await sign(
        {
          sub: 'rt-ws-upgrade',
          workspaceId: 'ws-upgrade-1',
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        SECRET,
        'HS256'
      );

      const res = await app.request(`/ws/runtime?token=${token}`, {
        headers: { Upgrade: 'websocket' },
      });
      expect(res.status).toBe(101);
      expect(runtimeBridge.hasConnection('ws-upgrade-1')).toBe(true);

      const messageHandlers = listeners.get('message') ?? [];
      expect(messageHandlers.length).toBeGreaterThan(0);

      // Ping -> Pong
      for (const h of messageHandlers) {
        h({ data: JSON.stringify({ type: 'ping', id: 'p-1' }) });
      }
      expect(sentMessages).toHaveLength(1);
      expect(JSON.parse(sentMessages[0])).toMatchObject({ type: 'pong', replyTo: 'p-1' });

      // Binary ArrayBuffer RPC response & invalid JSON ignored safely
      const rpcPromise = sendRuntimeRpc('ws-upgrade-1', 'git.status', {}, 5000);
      const req = JSON.parse(sentMessages[1]);
      const encoded = new TextEncoder().encode(
        JSON.stringify({
          type: 'rpc.response',
          requestId: req.requestId,
          ok: true,
          result: { branch: 'main' },
        })
      );
      for (const h of messageHandlers) {
        h({ data: encoded });
        h({ data: 'not-valid-json{' });
      }
      await expect(rpcPromise).resolves.toEqual({ branch: 'main' });

      // Close event cleans up runtime registration
      for (const h of listeners.get('close') ?? []) {
        h({});
      }
      expect(runtimeBridge.hasConnection('ws-upgrade-1')).toBe(false);
    } finally {
      globalThis.Response = OriginalResponse;
      delete (globalThis as any).WebSocketPair;
    }

    // socket.send throwing marks runtime offline immediately
    runtimeBridge.registerConnection({
      runtimeId: 'rt-throw',
      workspaceId: 'ws-throw',
      socket: {
        send: () => {
          throw new Error('socket broken');
        },
      },
    });
    await expect(sendRuntimeRpc('ws-throw', 'git.status', {}, 500)).rejects.toThrow(
      RuntimeOfflineError
    );
    expect(runtimeBridge.hasConnection('ws-throw')).toBe(false);

    // reset() cancels pending RPCs cleanly
    runtimeBridge.registerConnection({
      runtimeId: 'rt-reset',
      workspaceId: 'ws-reset',
      socket: { send: () => {} },
    });
    const pendingReset = sendRuntimeRpc('ws-reset', 'git.status', {}, 5000);
    runtimeBridge.reset();
    await expect(pendingReset).rejects.toThrow(RuntimeOfflineError);
  });
});
