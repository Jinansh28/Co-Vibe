import { createHash } from 'node:crypto';
import http from 'node:http';
import net, { type AddressInfo, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckRuntimeGrantAccess } from '../src/auth/tokenManager.js';
import { checkGrantWithWorker } from '../src/server/runtimePairing.js';
import {
  WorkerClient,
  type ConnectionState,
  type WorkerClientOptions,
} from '../src/server/workerClient.js';

const BACKOFF = [1000, 2000, 5000];
const grant = () => ({ workspaceId: 'ws-1', exp: Math.floor(Date.now() / 1000) + 3600 });

/** A socket that reports only what the test says. Closing it reports nothing by itself. */
class SilentSocket {
  static all: SilentSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor() {
    SilentSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  fail() {
    this.onerror?.();
  }
  end(code = 1006, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

describe('WorkerClient reconnection (BUG-040)', () => {
  const sockets = SilentSocket.all;
  const last = () => sockets[sockets.length - 1];
  const inUse = () => sockets.filter(({ readyState }) => readyState < 2);
  let client: WorkerClient;
  let states: ConnectionState[];

  function start(options: Partial<WorkerClientOptions> = {}) {
    client = new WorkerClient({
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token',
      grant: grant(),
      reconnectBackoffMs: BACKOFF,
      webSocketCtor: SilentSocket as unknown as typeof WebSocket,
      ...options,
    });
    states = [];
    client.onStateChange((state) => states.push(state));
    client.connect();
    return client;
  }

  beforeEach(() => {
    sockets.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => {
    client?.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('tries again after an error that no close follows, until it is connected', () => {
    start();
    for (const [index, delay] of [1000, 2000, 5000, 5000].entries()) {
      last().fail();
      expect(client.getState()).toBe('reconnecting');
      vi.advanceTimersByTime(delay - 1);
      expect(sockets).toHaveLength(index + 1);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(index + 2);
      expect(inUse()).toHaveLength(1);
    }
    last().open();
    expect(client.getState()).toBe('connected');
    expect(states).toEqual(['connecting', 'reconnecting', 'connected']);
  });

  it('tries again when an attempt reports nothing at all', () => {
    start({ connectTimeoutMs: 10_000 });
    vi.advanceTimersByTime(9_999);
    expect(client.getState()).toBe('connecting');
    vi.advanceTimersByTime(1);
    expect(client.getState()).toBe('reconnecting');
    expect(inUse()).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    last().open();
    vi.advanceTimersByTime(12_000);
    expect(client.getState()).toBe('connected');
    expect(sockets).toHaveLength(2);
  });

  it('plans one attempt for an error with a close, before and after the connection opened', () => {
    start();
    const plan = () => {
      const { onerror, onclose } = last();
      // Both events are already on their way, in either order and more than once.
      onerror!();
      onclose!({ code: 1006 });
      onerror!();
      onclose!({ code: 1006 });
      expect(vi.getTimerCount()).toBe(1);
    };
    plan();
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(2);
    last().open();
    plan();
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(3);
    vi.advanceTimersByTime(9_000);
    expect(sockets).toHaveLength(3);
  });

  it.each([
    ['an error without a close', (socket: SilentSocket) => socket.fail()],
    ['a close', (socket: SilentSocket) => socket.end()],
  ])('recovers an open connection after %s', (_name, lose) => {
    start();
    last().open();
    lose(last());
    expect(client.getState()).toBe('reconnecting');
    expect(() => client.send({})).toThrow('not connected');
    expect(inUse()).toHaveLength(0);
    vi.advanceTimersByTime(1000);
    last().open();
    expect(states).toEqual(['connecting', 'connected', 'reconnecting', 'connected']);
  });

  it('starts again with the shortest delay after a successful connection', () => {
    start();
    last().fail();
    vi.advanceTimersByTime(1000);
    last().fail();
    expect(client.getBackoffDelay()).toBe(5000);
    vi.advanceTimersByTime(2000);
    last().open();
    expect(client.getBackoffDelay()).toBe(1000);
    last().fail();
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(4);
  });

  it('never has two attempts, also when connect() is called during one', () => {
    start();
    client.onStateChange((state) => {
      if (state === 'reconnecting') client.connect();
    });
    client.connect();
    expect(sockets).toHaveLength(1);
    last().fail();
    client.connect();
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    // The second attempt is under way, and the state is still `reconnecting`.
    client.connect();
    expect(sockets).toHaveLength(2);
    expect(inUse()).toHaveLength(1);
  });

  it('ignores everything that an earlier socket still reports', () => {
    start({ heartbeatIntervalMs: 60_000 });
    const [first] = sockets;
    const { onopen, onerror, onclose, onmessage } = first;
    first.fail();
    onopen!();
    expect(client.getState()).toBe('reconnecting');
    vi.advanceTimersByTime(1000);
    const [, second] = sockets;
    onopen!();
    expect(client.getState()).toBe('reconnecting');
    second.open();
    const received = vi.fn();
    client.onMessage(received);
    onerror!();
    onclose!({ code: 1008 });
    onmessage!({ data: '{}' });
    expect(client.getState()).toBe('connected');
    expect(received).not.toHaveBeenCalled();
    client.send({ to: 'second' });
    expect(second.sent).toHaveLength(1);
    expect(first.sent).toHaveLength(0);
    vi.advanceTimersByTime(20_000);
    expect(sockets).toHaveLength(2);
  });

  it.each([
    ['during the first attempt', () => {}],
    ['while it waits for the next attempt', () => last().fail()],
    [
      'during a later attempt',
      () => {
        last().fail();
        vi.advanceTimersByTime(1000);
      },
    ],
    ['while connected', () => last().open()],
  ])('stays stopped after disconnect() %s', (_name, prepare) => {
    start();
    prepare();
    const count = sockets.length;
    const { onopen, onerror, onclose } = last();
    client.disconnect();
    expect(vi.getTimerCount()).toBe(0);
    expect(inUse()).toHaveLength(0);
    onopen?.();
    onerror?.();
    onclose?.({ code: 1006 });
    vi.advanceTimersByTime(60_000);
    expect(client.getState()).toBe('closed');
    expect(sockets).toHaveLength(count);
  });

  it.each<ConnectionState>(['connecting', 'reconnecting', 'connected'])(
    'stays stopped when a listener disconnects it on `%s`',
    (moment) => {
      client = new WorkerClient({
        workerUrl: 'ws://localhost:8787/ws/runtime',
        token: 'token',
        grant: grant(),
        webSocketCtor: SilentSocket as unknown as typeof WebSocket,
      });
      client.onStateChange((state) => {
        if (state === moment) client.disconnect();
      });
      client.connect();
      if (moment === 'connected') last().open();
      else last().fail();
      expect(client.getState()).toBe('closed');
      expect(vi.getTimerCount()).toBe(0);
      expect(inUse()).toHaveLength(0);
    }
  );

  it('does not repeat an operation or its answer on the next connection', async () => {
    start();
    let finish!: (result: string) => void;
    const commit = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    client.registerRpcHandler('git.commit', commit);
    last().open();
    last().onmessage!({
      data: JSON.stringify({
        type: 'rpc.request',
        requestId: 'request-1',
        method: 'git.commit',
        workspaceId: 'ws-1',
        params: { message: 'Once' },
      }),
    });
    expect(commit).toHaveBeenCalledOnce();
    last().fail();
    vi.advanceTimersByTime(1000);
    last().open();
    finish('done');
    await vi.advanceTimersByTimeAsync(100);
    expect(commit).toHaveBeenCalledOnce();
    expect(sockets.flatMap(({ sent }) => sent)).toEqual([]);
  });

  describe('the reason why it stopped for good (BUG-055)', () => {
    const expired = () => ({ workspaceId: 'ws-1', exp: Math.floor(Date.now() / 1000) + 2 });

    it.each([
      ['Runtime access revoked', 'revoked'],
      ['Runtime pairing expired', 'expired'],
      ['Runtime connection replaced', 'replaced'],
      ['Something the runtime does not know', 'refused'],
    ])('is known when the Worker says "%s"', (said, reason) => {
      start();
      last().open();
      last().end(1008, said);
      expect(client.getState()).toBe('closed');
      expect(client.getStopReason()).toBe(reason);
    });

    it('is known when a new attempt is refused', async () => {
      start({ checkAccess: async () => 'revoked' });
      last().fail();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.getState()).toBe('closed');
      expect(client.getStopReason()).toBe('refused');
    });

    it('is known when the pairing expires during an outage', () => {
      start({ grant: expired() });
      last().fail();
      vi.advanceTimersByTime(1000);
      last().fail();
      vi.advanceTimersByTime(2000);
      expect(client.getStopReason()).toBe('expired');
    });

    it('is not invented for a lost connection or when the person stops the runtime', () => {
      start();
      last().open();
      last().end(1013, 'Runtime authorization unavailable');
      expect(client.getStopReason()).toBeNull();
      client.disconnect();
      expect(client.getStopReason()).toBeNull();
    });
  });

  describe('when the Worker does not accept the connection', () => {
    const answers = (...results: Awaited<ReturnType<CheckRuntimeGrantAccess>>[]) =>
      vi.fn(async () => results.shift() ?? 'unavailable');

    it('stops if the pairing is refused', async () => {
      const checkAccess = answers('unavailable', 'allowed', 'revoked');
      start({ checkAccess });
      for (const delay of [1000, 2000]) {
        last().fail();
        await vi.advanceTimersByTimeAsync(delay);
      }
      expect(sockets).toHaveLength(3);
      expect(client.getState()).toBe('reconnecting');
      last().fail();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(client.getState()).toBe('closed');
      expect(sockets).toHaveLength(3);
      expect(checkAccess).toHaveBeenCalledTimes(3);
    });

    it('keeps trying if the check fails, and never runs two checks', async () => {
      let refuse!: (error: Error) => void;
      const checkAccess = vi.fn(
        () => new Promise<'allowed'>((_resolve, reject) => (refuse = reject))
      );
      start({ checkAccess });
      last().fail();
      await vi.advanceTimersByTimeAsync(1000);
      last().fail();
      expect(checkAccess).toHaveBeenCalledOnce();
      refuse(new Error('offline'));
      await vi.advanceTimersByTimeAsync(2000);
      last().fail();
      expect(checkAccess).toHaveBeenCalledTimes(2);
      expect(client.getState()).toBe('reconnecting');
    });

    it('ignores a late refusal once the Worker accepted the pairing', async () => {
      let answer!: (access: 'revoked') => void;
      start({ checkAccess: () => new Promise((resolve) => (answer = resolve)) });
      last().fail();
      vi.advanceTimersByTime(1000);
      last().open();
      answer('revoked');
      await vi.advanceTimersByTimeAsync(0);
      expect(client.getState()).toBe('connected');
    });

    it('does not check a pairing whose open connection was lost', () => {
      const checkAccess = answers();
      start({ checkAccess });
      last().open();
      last().end(1013);
      expect(checkAccess).not.toHaveBeenCalled();
      expect(client.getState()).toBe('reconnecting');
    });

    it('stops without a check when the pairing has expired', () => {
      start({ grant: { workspaceId: 'ws-1', exp: Math.floor(Date.now() / 1000) + 2 } });
      last().fail();
      vi.advanceTimersByTime(1000);
      last().fail();
      vi.advanceTimersByTime(2000);
      expect(client.getState()).toBe('closed');
      expect(sockets).toHaveLength(2);
    });
  });
});

/** No fake socket here: what Node's own WebSocket reports is the cause of BUG-040. */
describe('WorkerClient reconnection with the WebSocket of Node (BUG-040)', () => {
  type Upgrade = 'accept' | 'drop' | 'ignore' | number;
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  /** A local server that treats upgrades as told, and answers the pairing check with `access`. */
  async function startServer(upgrade: Upgrade, access = 204) {
    const open = new Set<Socket>();
    const state = { upgrade, access, upgrades: 0, checks: 0, accepted: [] as Socket[] };
    const server = http.createServer((_request, response) => {
      state.checks++;
      response.writeHead(state.access, { Connection: 'close' }).end();
    });
    server.on('connection', (socket) => {
      open.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => open.delete(socket));
    });
    server.on('upgrade', (request, socket: Socket) => {
      state.upgrades++;
      socket.resume();
      if (state.upgrade === 'drop') return void socket.destroy();
      if (state.upgrade === 'ignore') return;
      if (state.upgrade !== 'accept')
        return void socket.end(
          `HTTP/1.1 ${state.upgrade} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`
        );
      const key = `${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${createHash('sha1').update(key).digest('base64')}\r\n\r\n`
      );
      state.accepted.push(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => {
      for (const socket of open) socket.destroy();
      return new Promise((resolve) => server.close(resolve));
    });
    return Object.assign(state, {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    });
  }

  /** An address where nothing listens. */
  async function refusingUrl() {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return `http://127.0.0.1:${port}`;
  }

  /** Counts attempts, and can send later ones elsewhere, so no test needs a port twice. */
  function start(url: string, options: Partial<WorkerClientOptions> = {}) {
    const route = { url, attempts: 0 };
    class Routed extends WebSocket {
      constructor() {
        route.attempts++;
        super(`${route.url.replace('http', 'ws')}/ws/runtime`);
      }
    }
    const client = new WorkerClient({
      workerUrl: 'ws://unused.invalid/ws/runtime',
      token: 'token',
      grant: grant(),
      reconnectBackoffMs: [20, 40, 60],
      connectTimeoutMs: 400,
      webSocketCtor: Routed as unknown as typeof WebSocket,
      checkAccess: () => checkGrantWithWorker(new URL(route.url), 'token'),
      ...options,
    });
    cleanups.push(() => client.disconnect());
    client.connect();
    return { client, route };
  }
  const state = (client: WorkerClient, expected: ConnectionState) =>
    vi.waitFor(() => expect(client.getState()).toBe(expected), { timeout: 4000, interval: 5 });

  it('keeps trying an address that refuses connections, and recovers', async () => {
    const { client, route } = start(await refusingUrl());
    await vi.waitFor(() => expect(route.attempts).toBeGreaterThanOrEqual(4), 4000);
    expect(client.getState()).toBe('reconnecting');
    const server = await startServer('accept');
    route.url = server.url;
    await state(client, 'connected');
    expect(server.accepted).toHaveLength(1);
  });

  it.each<[string, Upgrade]>([
    ['answers with HTTP 503', 503],
    ['drops the connection', 'drop'],
    ['never answers', 'ignore'],
  ])('recovers from a Worker that %s', async (_name, upgrade) => {
    const server = await startServer(upgrade);
    const { client } = start(server.url);
    await vi.waitFor(() => expect(server.upgrades).toBeGreaterThanOrEqual(3), 4000);
    server.upgrade = 'accept';
    await state(client, 'connected');
    expect(server.accepted).toHaveLength(1);
  });

  it('recovers from a lost connection, and keeps one connection', async () => {
    const server = await startServer('accept');
    const { client } = start(server.url);
    for (let round = 1; round <= 3; round++) {
      await vi.waitFor(() => expect(server.accepted).toHaveLength(round), 4000);
      await state(client, 'connected');
      server.accepted[round - 1].resetAndDestroy();
      await state(client, 'reconnecting');
    }
    await state(client, 'connected');
    expect(server.upgrades).toBe(4);
  });

  it.each([401, 403])('stops when the Worker refuses the pairing with %i', async (status) => {
    const server = await startServer(status, status);
    const { client } = start(server.url);
    await state(client, 'closed');
    const { upgrades } = server;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(server.upgrades).toBe(upgrades);
    expect(server.checks).toBeGreaterThanOrEqual(1);
  });

  it('leaves nothing behind when it is stopped during an attempt', async () => {
    const server = await startServer('ignore');
    const { client } = start(server.url);
    await vi.waitFor(() => expect(server.upgrades).toBe(1), 4000);
    client.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(server.upgrades).toBe(1);
    expect(client.getState()).toBe('closed');
  });
});
