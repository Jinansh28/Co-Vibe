import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { vi } from 'vitest';
import app from '../../../apps/api/src/index.js';
import { createRoomNamespace } from '../../../apps/api/tests/helpers/supabaseStub.js';
import { rootDir } from '../../../scripts/lib/guard.ts';
import { makeTempDir, removeTempDir } from '../runtimes.ts';
import { startFakeSupabase } from './fakeSupabase.ts';
import { localTarget, workerBindings } from './localWorker.ts';

/** One end of a Worker's WebSocketPair. The other end is a real network socket. */
class ServerSocket {
  peer?: { send(data: unknown): void; close(code?: number, reason?: string): void };
  private readonly waiting: unknown[] = [];
  private readonly listeners = new Map<string, Array<(event: any) => unknown>>();
  readyState = 1;
  accept() {}
  addEventListener(type: string, listener: (event: any) => unknown) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, event: object) {
    if (type === 'close') this.readyState = 3;
    for (const listener of this.listeners.get(type) ?? []) void listener(event);
  }
  send(data: unknown) {
    if (this.peer) this.peer.send(data);
    else this.waiting.push(data);
  }
  close(code?: number, reason?: string) {
    this.readyState = 3;
    this.peer?.close(code, reason);
  }
  connect(peer: NonNullable<ServerSocket['peer']>) {
    this.peer = peer;
    for (const data of this.waiting.splice(0)) peer.send(data);
  }
}

/**
 * Runs the Worker's code in Node, over real HTTP and WebSockets, with a fake Supabase. Node
 * lets one request use another request's socket. Cloudflare does not (TASK-061), so a pass
 * here shows that routing is correct, not that the deployed bridge works.
 */
export async function startNodeApi() {
  const apiRequire = createRequire(path.join(rootDir, 'apps/api/package.json'));
  const wranglerRequire = createRequire(apiRequire.resolve('wrangler/package.json'));
  const { WebSocketServer } = createRequire(wranglerRequire.resolve('miniflare'))('ws');

  const NativeResponse = globalThis.Response;
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0: object;
      1 = new ServerSocket();
      constructor() {
        this[0] = { server: this[1] };
      }
    }
  );
  vi.stubGlobal(
    'Response',
    class extends NativeResponse {
      constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
        const upgraded = init?.status === 101;
        super(body, upgraded ? { headers: init.headers } : init);
        if (!upgraded) return;
        Object.defineProperty(this, 'status', { value: 101 });
        Object.defineProperty(this, 'webSocket', { value: init.webSocket });
      }
    }
  );

  const dir = makeTempDir('node-api');
  const supabase = await startFakeSupabase();
  const bindings: Record<string, unknown> = workerBindings(supabase.url);
  bindings.WORKSPACE_ROOM = createRoomNamespace(() => bindings as never).binding;

  const toRequest = async (req: http.IncomingMessage) => {
    const chunks: Buffer[] = [];
    if (!['GET', 'HEAD'].includes(req.method!))
      for await (const chunk of req) chunks.push(chunk as Buffer);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers))
      if (typeof value === 'string') headers.set(name, value);
    // Node's Request drops this header, so it is added again where the Worker reads it.
    const request = new Request(`http://${req.headers.host}${req.url}`, {
      method: req.method,
      headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    return request;
  };
  const server = http.createServer(async (req, res) => {
    const response = await app.fetch(await toRequest(req), bindings as never);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', async (req, socket, head) => {
    const response = await app.fetch(await toRequest(req), bindings as never);
    const end = (response as unknown as { webSocket?: { server: ServerSocket } }).webSocket?.server;
    if (response.status !== 101 || !end) {
      socket.end(`HTTP/1.1 ${response.status} Refused\r\nConnection: close\r\n\r\n`);
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws: any) => {
      ws.on('message', (data: Buffer, binary: boolean) =>
        end.emit('message', { data: binary ? data : data.toString() })
      );
      ws.on('close', (code: number, reason: Buffer) =>
        end.emit('close', { code, reason: reason.toString() })
      );
      ws.on('error', () => end.emit('error', {}));
      end.connect(ws);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    target: localTarget(supabase.url, api, dir),
    supabase,
    async stop() {
      for (const ws of sockets.clients) ws.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await supabase.stop();
      vi.unstubAllGlobals();
      removeTempDir(dir);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
