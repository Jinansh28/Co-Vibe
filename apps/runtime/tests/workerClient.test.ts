import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkerClient, type ConnectionState } from '../src/server/workerClient.js';

class MockWebSocket {
  public static instances: MockWebSocket[] = [];
  public url: string;
  public readyState: number = 0; // 0: CONNECTING, 1: OPEN, 2: CLOSING, 3: CLOSED

  public onopen: (() => void) | null = null;
  public onmessage: ((event: { data: any }) => void) | null = null;
  public onerror: ((event: any) => void) | null = null;
  public onclose: ((event: any) => void) | null = null;

  public sentMessages: string[] = [];
  public autoConnect: boolean = true;

  constructor(
    url: string,
    public options?: { headers?: Record<string, string> }
  ) {
    this.url = url;
    MockWebSocket.instances.push(this);

    if (this.autoConnect) {
      setTimeout(() => {
        if (this.readyState === 0) {
          this.readyState = 1;
          if (this.onopen) this.onopen();
        }
      }, 10);
    }
  }

  public send(data: string) {
    this.sentMessages.push(data);
  }

  public close() {
    this.readyState = 3;
    if (this.onclose) this.onclose({ code: 1000, reason: 'Normal closure' });
  }

  public simulateMessage(data: any) {
    if (this.onmessage) {
      const msgStr = typeof data === 'string' ? data : JSON.stringify(data);
      this.onmessage({ data: msgStr });
    }
  }

  public simulateError(err: any = new Error('Socket error')) {
    if (this.onerror) this.onerror(err);
    this.close();
  }
}

describe('WorkerClient — Outbound WebSocket Runtime Channel', () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('initializes in disconnected state', () => {
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'test-runtime-token-123',
      webSocketCtor: MockWebSocket as any,
    });

    expect(client.getState()).toBe('disconnected');
  });

  it('checks RPC workspace scope and drops an old response after reconnect', async () => {
    const client = new WorkerClient({
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'runtime-grant',
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      webSocketCtor: MockWebSocket as unknown as typeof WebSocket,
    });
    let complete!: (value: string) => void;
    const handler = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          complete = resolve;
        })
    );
    client.registerRpcHandler('git.status', handler);
    client.connect();
    await vi.advanceTimersByTimeAsync(20);
    const originalSocket = MockWebSocket.instances[0];
    const request = { type: 'rpc.request', requestId: 'req', method: 'git.status', params: {} };
    originalSocket.simulateMessage({ ...request, workspaceId: 'other-workspace' });
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.parse(originalSocket.sentMessages[0])).toMatchObject({
      ok: false,
      error: { code: 'WORKSPACE_MISMATCH' },
    });

    originalSocket.simulateMessage({ ...request, workspaceId: 'ws-123' });
    expect(handler).toHaveBeenCalledOnce();
    originalSocket.close();
    await vi.advanceTimersByTimeAsync(1020);
    const replacement = MockWebSocket.instances[1];
    complete('old result');
    await Promise.resolve();
    expect(replacement.sentMessages).toHaveLength(0);
    client.disconnect();
  });

  it('sends the token in a header, never in the address, and transitions through connecting to connected state', async () => {
    const stateChanges: ConnectionState[] = [];
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'test-runtime-token-123',
      webSocketCtor: MockWebSocket as any,
    });

    client.onStateChange((state) => stateChanges.push(state));

    client.connect();
    expect(client.getState()).toBe('connecting');
    expect(MockWebSocket.instances.length).toBe(1);
    expect(MockWebSocket.instances[0].url).toBe('ws://localhost:8787/ws/runtime');
    expect(MockWebSocket.instances[0].options).toEqual({
      headers: { Authorization: 'Bearer test-runtime-token-123' },
    });

    await vi.advanceTimersByTimeAsync(20);
    expect(client.getState()).toBe('connected');
    expect(stateChanges).toEqual(['connecting', 'connected']);

    client.disconnect();
    expect(client.getState()).toBe('closed');
  });

  it('supports token provider function', async () => {
    const tokenFn = vi.fn().mockReturnValue('dynamic-token-456');
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'wss://worker.dev/ws/runtime',
      token: tokenFn,
      webSocketCtor: MockWebSocket as any,
    });

    client.connect();
    expect(tokenFn).toHaveBeenCalled();
    expect(MockWebSocket.instances[0].url).toBe('wss://worker.dev/ws/runtime');
    expect(MockWebSocket.instances[0].options?.headers?.Authorization).toBe(
      'Bearer dynamic-token-456'
    );
    client.disconnect();
  });

  it('sends heartbeat ping message periodically when connected', async () => {
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-abc',
      heartbeatIntervalMs: 1000,
      webSocketCtor: MockWebSocket as any,
    });

    client.connect();
    await vi.advanceTimersByTimeAsync(20); // open socket
    expect(client.getState()).toBe('connected');

    const mockSocket = MockWebSocket.instances[0];

    // Fast-forward 1000ms for 1st heartbeat
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockSocket.sentMessages.length).toBe(1);

    const firstPing = JSON.parse(mockSocket.sentMessages[0]);
    expect(firstPing.type).toBe('ping');
    expect(firstPing.id).toMatch(/^ping-\d+$/);

    // Fast-forward another 1000ms for 2nd heartbeat
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockSocket.sentMessages.length).toBe(2);

    client.disconnect();
  });

  it('reconnects after three unanswered heartbeats, and any message counts as an answer', async () => {
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-abc',
      heartbeatIntervalMs: 1000,
      webSocketCtor: MockWebSocket as any,
    });
    client.connect();
    await vi.advanceTimersByTimeAsync(20);
    const [silent] = MockWebSocket.instances;
    await vi.advanceTimersByTimeAsync(3000);
    silent.simulateMessage({ type: 'pong' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(client.getState()).toBe('connected');
    expect(silent.sentMessages).toHaveLength(6);

    await vi.advanceTimersByTimeAsync(1000);
    expect(client.getState()).toBe('reconnecting');
    expect(silent.readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(1020);
    expect(client.getState()).toBe('connected');
    expect(MockWebSocket.instances).toHaveLength(2);

    // The new connection starts with a full allowance.
    await vi.advanceTimersByTimeAsync(3000);
    expect(client.getState()).toBe('connected');
    client.disconnect();
  });

  it('sends and receives custom JSON messages', async () => {
    const receivedMessages: any[] = [];
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-abc',
      webSocketCtor: MockWebSocket as any,
    });

    client.onMessage((msg) => receivedMessages.push(msg));
    client.connect();
    await vi.advanceTimersByTimeAsync(20);

    const mockSocket = MockWebSocket.instances[0];

    // Send payload
    client.send({ type: 'exec', command: 'node -v' });
    expect(mockSocket.sentMessages).toHaveLength(1);
    expect(JSON.parse(mockSocket.sentMessages[0])).toEqual({ type: 'exec', command: 'node -v' });

    // Simulate incoming server message
    mockSocket.simulateMessage({ type: 'execResult', stdout: 'v20.0.0' });
    expect(receivedMessages).toEqual([{ type: 'execResult', stdout: 'v20.0.0' }]);

    client.disconnect();
  });

  it('calculates backoff delay correctly (1s -> 2s -> 5s)', () => {
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-abc',
      reconnectBackoffMs: [1000, 2000, 5000],
      webSocketCtor: MockWebSocket as any,
    });

    expect(client.getBackoffDelay()).toBe(1000);
  });

  it('automatically reconnects with backoff on disconnect without duplicate sockets', async () => {
    const stateChanges: ConnectionState[] = [];
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-abc',
      reconnectBackoffMs: [1000, 2000, 5000],
      webSocketCtor: MockWebSocket as any,
    });

    client.onStateChange((state) => stateChanges.push(state));
    client.connect();
    await vi.advanceTimersByTimeAsync(20); // Connect socket #1
    expect(client.getState()).toBe('connected');
    expect(MockWebSocket.instances.length).toBe(1);

    // Simulate socket disconnect
    const socket1 = MockWebSocket.instances[0];
    socket1.simulateError();

    expect(client.getState()).toBe('reconnecting');

    // Calling connect() while reconnecting should NOT spawn duplicate sockets
    client.connect();
    expect(MockWebSocket.instances.length).toBe(1);

    // Advance by backoff duration 1000ms
    await vi.advanceTimersByTimeAsync(1000);
    expect(MockWebSocket.instances.length).toBe(2); // Socket #2 created

    // Connect socket #2
    await vi.advanceTimersByTimeAsync(20);
    expect(client.getState()).toBe('connected');

    client.disconnect();
    expect(client.getState()).toBe('closed');
  });

  it.each([
    [1013, 'authorization is temporarily unavailable', 2],
    [1008, 'access is revoked', 1],
  ])('on close %i because %s, opens %i socket(s) in total', async (code, _reason, sockets) => {
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-123',
      reconnectBackoffMs: [1000],
      webSocketCtor: MockWebSocket as any,
    });
    void client.connect();
    await vi.advanceTimersByTimeAsync(20);
    expect(client.getState()).toBe('connected');

    const first = MockWebSocket.instances[0];
    first.readyState = 3;
    first.onclose!({ code });
    await vi.advanceTimersByTimeAsync(1100);

    expect(MockWebSocket.instances).toHaveLength(sockets);
    expect(client.getState()).toBe(sockets === 2 ? 'connected' : 'closed');
    client.disconnect();
  });

  it('stops reconnection timers when manually disconnected', async () => {
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-abc',
      reconnectBackoffMs: [1000, 2000, 5000],
      webSocketCtor: MockWebSocket as any,
    });

    client.connect();
    await vi.advanceTimersByTimeAsync(20);

    const socket1 = MockWebSocket.instances[0];
    socket1.simulateError();
    expect(client.getState()).toBe('reconnecting');

    // Manual disconnect while reconnecting
    client.disconnect();
    expect(client.getState()).toBe('closed');

    // Advance time beyond backoff
    await vi.advanceTimersByTimeAsync(5000);
    expect(MockWebSocket.instances.length).toBe(1); // No second socket created
  });

  it('throws error when trying to send on disconnected socket', () => {
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-abc',
      webSocketCtor: MockWebSocket as any,
    });

    expect(() => client.send({ hello: 'world' })).toThrow(
      'Cannot send message: WebSocket is not connected'
    );
  });

  it('dispatches rpc.request messages to registered handlers, emits correlated rpc.response, and redacts secrets on error', async () => {
    const client = new WorkerClient({
      grant: { workspaceId: 'ws-123', exp: Math.floor(Date.now() / 1000) + 3600 },
      workerUrl: 'ws://localhost:8787/ws/runtime',
      token: 'token-abc',
      webSocketCtor: MockWebSocket as any,
    });

    client.registerRpcHandler('git.status', async (params, req) => {
      return {
        workspaceId: req.workspaceId,
        staged: [],
        modified: [String(params.file || 'a.ts')],
        untracked: [],
      };
    });

    client.registerRpcHandler('git.clone', async () => {
      throw new Error('Clone failed with token ghp_123456789012345678901234567890abcdef');
    });

    client.connect();
    await vi.advanceTimersByTimeAsync(20);

    const mockSocket = MockWebSocket.instances[0];

    // Valid RPC request
    mockSocket.simulateMessage({
      type: 'rpc.request',
      requestId: 'req-1',
      method: 'git.status',
      workspaceId: 'ws-123',
      params: { file: 'index.ts' },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(mockSocket.sentMessages).toHaveLength(1);
    const resp1 = JSON.parse(mockSocket.sentMessages[0]);
    expect(resp1).toEqual({
      type: 'rpc.response',
      requestId: 'req-1',
      ok: true,
      result: { workspaceId: 'ws-123', staged: [], modified: ['index.ts'], untracked: [] },
    });

    // Unregistered method
    mockSocket.simulateMessage({
      type: 'rpc.request',
      requestId: 'req-2',
      method: 'git.diff',
      workspaceId: 'ws-123',
      params: {},
    });

    await vi.advanceTimersByTimeAsync(0);
    const resp2 = JSON.parse(mockSocket.sentMessages[1]);
    expect(resp2.ok).toBe(false);
    expect(resp2.error.code).toBe('METHOD_NOT_FOUND');

    // Secret redaction on handler error
    mockSocket.simulateMessage({
      type: 'rpc.request',
      requestId: 'req-3',
      method: 'git.clone',
      workspaceId: 'ws-123',
      params: {},
    });

    await vi.advanceTimersByTimeAsync(0);
    const resp3 = JSON.parse(mockSocket.sentMessages[2]);
    expect(resp3.ok).toBe(false);
    expect(resp3.error.message).not.toContain('ghp_123456789012345678901234567890abcdef');

    client.disconnect();
  });

  it(
    'wires registerRuntimeRpcHandlers to GitManager and ChangeSetManager on real workspace',
    { timeout: 30000 },
    async () => {
      vi.useRealTimers();
      const os = await import('node:os');
      const path = await import('node:path');
      const fs = await import('node:fs/promises');
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const execFileAsync = promisify(execFile);

      const { registerRuntimeRpcHandlers } = await import('../src/server/runtimeRpcHandlers.js');
      const { DockerManager } = await import('../src/docker/DockerManager.js');
      const { ProcessManager } = await import('../src/process/ProcessManager.js');

      const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'rt-rpc-git-'));
      await execFileAsync('git', ['init'], { cwd: tmpWs });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: tmpWs });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpWs });
      await fs.writeFile(path.join(tmpWs, 'app.ts'), 'export const v = 1;\n');
      await execFileAsync('git', ['add', '.'], { cwd: tmpWs });
      await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tmpWs });
      await fs.writeFile(path.join(tmpWs, 'app.ts'), 'export const v = 2;\n');

      const dockerManager = new DockerManager();
      const processManager = new ProcessManager(dockerManager);

      const client = new WorkerClient({
        grant: { workspaceId: 'ws-real', exp: Math.floor(Date.now() / 1000) + 3600 },
        workerUrl: 'ws://localhost:8787/ws/runtime',
        token: 'token-abc',
        webSocketCtor: MockWebSocket as any,
      });

      registerRuntimeRpcHandlers(client, {
        dockerManager,
        processManager,
        resolveWorkspaceRoot: () => tmpWs,
      });

      client.connect();
      await new Promise((r) => setTimeout(r, 30));
      const mockSocket = MockWebSocket.instances[0];

      mockSocket.simulateMessage({
        type: 'rpc.request',
        requestId: 'rpc-git-status',
        method: 'git.status',
        workspaceId: 'ws-real',
        params: {},
      });

      const deadline = Date.now() + 5000;
      let statusMsg: any;
      while (Date.now() < deadline) {
        statusMsg = mockSocket.sentMessages
          .map((m) => JSON.parse(m))
          .find((m) => m.requestId === 'rpc-git-status');
        if (statusMsg) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(statusMsg?.ok).toBe(true);
      expect(statusMsg?.result?.modified).toContain('app.ts');

      client.disconnect();
      await fs.rm(tmpWs, { recursive: true, force: true }).catch(() => {});
    }
  );
});
