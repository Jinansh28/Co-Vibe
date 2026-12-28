import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http, { type Server } from 'node:http';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import type { PassThrough } from 'node:stream';
import path from 'node:path';
import fs from 'node:fs/promises';
import { TokenManager } from '../src/auth/tokenManager.js';
import { DockerManager } from '../src/docker/DockerManager.js';
import { ProcessManager } from '../src/process/ProcessManager.js';
import { createPairingServer, parseJsonBody } from '../src/server/pairingServer.js';

function createMockDockerDeps() {
  // The Docker here is not real. `hostAccount.test.ts` covers the account that Linux needs.
  const dockerManager = new DockerManager(undefined, { platform: 'win32', root: false });
  const dockerInst = dockerManager.getDockerInstance() as unknown as {
    createContainer: (opts: any) => Promise<{ id: string }>;
    getContainer: (id: string) => any;
    modem: { demuxStream: (stream: any, out: PassThrough, err: PassThrough) => void };
  };

  const spawnedContainerConfigs: any[] = [];
  const spawnedExecCmds: string[][] = [];
  const stdinWrites: string[] = [];

  vi.spyOn(dockerInst, 'createContainer').mockImplementation(async (opts: any) => {
    spawnedContainerConfigs.push(opts);
    return { id: `mock-container-${spawnedContainerConfigs.length}` } as any;
  });

  const activeStreams = new Map<any, { stdout: PassThrough; stderr: PassThrough; cmd: string[] }>();

  vi.spyOn(dockerInst.modem, 'demuxStream').mockImplementation(
    (stream: any, stdoutPass: PassThrough, stderrPass: PassThrough) => {
      const entry = activeStreams.get(stream);
      if (!entry) return;
      entry.stdout = stdoutPass;
      entry.stderr = stderrPass;

      const innerCmd = entry.cmd.slice(entry.cmd.indexOf('--') + 2);
      if (innerCmd[0] === 'node' && innerCmd[1] === 'long-running.js') {
        setTimeout(() => {
          if (!stream._destroyed) {
            stdoutPass.write(Buffer.from('alive\n'));
          }
        }, 10);
      } else {
        setTimeout(() => {
          if (!stream._destroyed) {
            stdoutPass.write(
              Buffer.from(`ran ${innerCmd.join(' ')} AIzaSyDummyKeyForUnitTesting1234567890abcd\n`)
            );
            stream.emit('end');
          }
        }, 10);
      }
    }
  );

  vi.spyOn(dockerInst, 'getContainer').mockImplementation(() => {
    return {
      start: vi.fn().mockResolvedValue(undefined),
      inspect: vi.fn().mockResolvedValue({ State: { Running: true } }),
      exec: vi.fn().mockImplementation(async (execOpts: { Cmd: string[] }) => {
        const cmd = execOpts.Cmd;
        // Kill / rm helper execs inside container
        if (cmd[0] === 'rm' || (cmd[0] === '/bin/sh' && !cmd.includes('--'))) {
          return {
            start: vi.fn().mockResolvedValue(null),
            inspect: vi.fn().mockResolvedValue({ Running: false, ExitCode: 0 }),
          };
        }

        spawnedExecCmds.push(cmd);
        const mockStream = new EventEmitter() as any;
        mockStream._destroyed = false;
        mockStream.destroyed = false;
        mockStream.writableEnded = false;
        mockStream.write = vi.fn((chunk: string) => {
          stdinWrites.push(chunk);
          return true;
        });
        mockStream.destroy = vi.fn(() => {
          mockStream._destroyed = true;
          mockStream.destroyed = true;
        });

        activeStreams.set(mockStream, {
          stdout: null as any,
          stderr: null as any,
          cmd,
        });

        return {
          start: vi.fn().mockResolvedValue(mockStream),
          inspect: vi.fn().mockResolvedValue({ Running: false, ExitCode: 0 }),
        };
      }),
    } as any;
  });

  const processManager = new ProcessManager(dockerManager);

  return {
    dockerManager,
    processManager,
    spawnedContainerConfigs,
    spawnedExecCmds,
    stdinWrites,
  };
}

describe('Pairing Server HTTP Endpoints', () => {
  let server: Server;
  let tokenManager: TokenManager;
  const defaultWorkspace = 'ws-route-tests';
  let authToken: string;
  let sandboxMocks: ReturnType<typeof createMockDockerDeps>;
  const approvedChallenge = '018d82aa-a302-7040-93ab-85393eff5e5c';
  const testPort = 7898;
  const baseUrl = `http://127.0.0.1:${testPort}`;

  beforeAll(async () => {
    tokenManager = new TokenManager();
    authToken = tokenManager.createLocalGrant(
      defaultWorkspace,
      Date.now() + 60_000,
      async () => 'allowed'
    ).token;
    sandboxMocks = createMockDockerDeps();
    server = createPairingServer(tokenManager, {
      dockerManager: sandboxMocks.dockerManager,
      processManager: sandboxMocks.processManager,
      approvePairing: async ({ workspaceId, challengeId }) => {
        if (challengeId !== approvedChallenge) return null;
        const iat = Math.floor(Date.now() / 1000);
        return {
          grant: {
            workspaceId,
            userId: 'fixture-account',
            sub: tokenManager.getIdentity().runtimeId,
            iat,
            exp: iat + 60,
            role: 'runtime',
            iss: 'co-vibe-worker',
            aud: 'co-vibe-runtime-bridge',
          },
          checkAccess: async () => 'allowed',
        };
      },
    });
    await new Promise<void>((resolve) => {
      server.listen(testPort, '127.0.0.1', resolve);
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    vi.restoreAllMocks();
  });

  function authHeaders(extra: Record<string, string> = {}) {
    const workspaceId = extra['X-Workspace-Id'] ?? defaultWorkspace;
    const validId =
      /^[a-zA-Z0-9._-]+$/.test(workspaceId) && !workspaceId.includes('..') && workspaceId !== '.';
    const token =
      workspaceId === defaultWorkspace || !validId
        ? authToken
        : tokenManager.createLocalGrant(workspaceId, Date.now() + 60_000, async () => 'allowed')
            .token;
    return { Authorization: `Bearer ${token}`, 'X-Workspace-Id': workspaceId, ...extra };
  }

  it('GET /health, GET /, and GET /api/v1/agent/info are accessible without token', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const healthData = (await healthRes.json()) as Record<string, any>;
    expect(healthData.status).toBe('ok');
    expect(healthData.service).toBe('local-runtime');

    const rootRes = await fetch(`${baseUrl}/`);
    expect(rootRes.status).toBe(200);

    const infoRes = await fetch(`${baseUrl}/api/v1/agent/info`);
    expect(infoRes.status).toBe(200);
  });

  describe('requests that must not harm the runtime or the files', () => {
    const files = (method: string, query: string, body?: unknown) =>
      fetch(`${baseUrl}/api/v1/files${query}`, {
        method,
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const onDisk = (name: string) =>
      path.join(process.cwd(), '.workspaces', defaultWorkspace, 'bug-audit', name);
    afterAll(() => fs.rm(path.dirname(onDisk('x')), { recursive: true, force: true }));

    /** `fetch` corrects addresses, so these are sent as they are. */
    const raw = (target: string, host = '127.0.0.1') =>
      new Promise<number>((resolve, reject) => {
        const request = http.request(
          { host: '127.0.0.1', port: testPort, path: target, headers: { host } },
          (response) => {
            response.resume();
            resolve(response.statusCode!);
          }
        );
        request.on('error', reject);
        request.end();
      });

    it('ends only the access of the pairing that stopped (BUG-052)', async () => {
      const [stopped, other] = [async () => 'allowed' as const, async () => 'allowed' as const];
      const grant = (check: typeof stopped) =>
        tokenManager.createLocalGrant(defaultWorkspace, Date.now() + 60_000, check).token;
      const [first, second] = [grant(stopped), grant(other)];
      const list = async (token: string) =>
        (
          await fetch(`${baseUrl}/api/v1/files`, {
            headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': defaultWorkspace },
          })
        ).status;
      expect([await list(first), await list(second)]).toEqual([200, 200]);
      tokenManager.revokePairing(stopped);
      expect([await list(first), await list(second)]).toEqual([401, 200]);
    });

    describe('a page that closes while its command starts (BUG-073)', () => {
      const start = (signal: AbortSignal) =>
        fetch(`${baseUrl}/api/v1/exec`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ cmd: 'node', args: ['a.js'] }),
          signal,
        }).catch(() => null);
      const pause = () => {
        let go!: () => void;
        return { wait: new Promise<void>((resolve) => (go = resolve)), go };
      };
      const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

      it('does not start it if the sandbox was not ready', async () => {
        const { dockerManager, processManager } = sandboxMocks;
        const ready = pause();
        const ensure = vi
          .spyOn(dockerManager, 'ensureWorkspaceContainer')
          .mockImplementationOnce(async () => (await ready.wait, 'container'));
        const spawn = vi.spyOn(processManager, 'spawnProcess');
        const before = spawn.mock.calls.length;
        const page = new AbortController();
        const request = start(page.signal);
        await vi.waitFor(() => expect(ensure).toHaveBeenCalled());
        page.abort();
        await request;
        await settle();
        ready.go();
        await settle();
        expect(spawn.mock.calls.length).toBe(before);
      });

      it('stops it if it was just starting', async () => {
        const { processManager } = sandboxMocks;
        const started = pause();
        const spawn = vi
          .spyOn(processManager, 'spawnProcess')
          .mockImplementationOnce(
            async () => (await started.wait, { wait: () => new Promise(() => {}) }) as never
          );
        const known = vi.spyOn(processManager, 'getProcess').mockReturnValue({} as never);
        const kill = vi.spyOn(processManager, 'killProcess').mockResolvedValue(undefined as never);
        const [spawned, killed] = [spawn.mock.calls.length, kill.mock.calls.length];
        try {
          const page = new AbortController();
          const request = start(page.signal);
          await vi.waitFor(() => expect(spawn.mock.calls.length).toBe(spawned + 1));
          page.abort();
          await request;
          await settle();
          started.go();
          await vi.waitFor(() => expect(kill.mock.calls.length).toBe(killed + 1));
          expect(kill.mock.calls.at(-1)![1]).toBe('SIGKILL');
        } finally {
          known.mockRestore();
          kill.mockRestore();
          spawn.mockRestore();
        }
      });
    });

    it('answers an address or host that cannot be read (BUG-058)', async () => {
      expect(await raw('//')).toBe(404);
      expect(await raw('/health', 'a b[')).toBe(200);
      expect(await raw('http://[')).toBe(400);
      expect(await raw('*')).toBe(400);
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
    });

    it('answers a request that fails unexpectedly, and goes on (BUG-058)', async () => {
      const failing = vi.spyOn(tokenManager, 'verifyLocalGrant').mockImplementationOnce(() => {
        throw new Error(`broken ${'AIzaSyDummyKeyForUnitTesting1234567890abcd'}`);
      });
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const answer = await files('GET', '');
      expect(answer.status).toBe(500);
      expect(await answer.json()).toEqual({ ok: false, error: 'The request failed.' });
      expect(JSON.stringify(log.mock.calls)).not.toContain('AIza');
      failing.mockRestore();
      log.mockRestore();
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
    });

    it('saves text of several bytes for each character unchanged (BUG-059)', async () => {
      const content = 'ह'.repeat(200_000) + '🎉é';
      const saved = await files('PUT', '/content?path=bug-audit/hindi.txt', { content });
      expect(saved.status).toBe(200);
      expect((await fs.readFile(onDisk('hindi.txt'), 'utf8')) === content).toBe(true);
    });

    it('never empties a file that exists (BUG-060)', async () => {
      const create = (name: string, type = 'file') =>
        files('POST', `?path=bug-audit/${name}`, { type });
      expect((await create('new.txt')).status).toBe(200);
      await fs.writeFile(onDisk('new.txt'), 'important');
      const again = await create('new.txt');
      expect(again.status).toBe(409);
      expect(await again.json()).toMatchObject({ error: expect.stringContaining('exists') });
      expect((await create('new.txt', 'folder')).status).toBe(409);
      expect(await fs.readFile(onDisk('new.txt'), 'utf8')).toBe('important');
      expect((await create('folder', 'folder')).status).toBe(200);
      expect((await create('folder', 'folder')).status).toBe(409);
    });

    it.each(['', '?path=', '?path=.', '?path=bug-audit/..'])(
      'does not delete or replace the whole workspace with "%s" (BUG-061)',
      async (query) => {
        await fs.mkdir(path.dirname(onDisk('x')), { recursive: true });
        await fs.writeFile(onDisk('kept.txt'), 'kept');
        expect((await files('DELETE', query)).status).toBe(400);
        expect((await files('POST', query, { type: 'folder' })).status).toBe(400);
        expect(await fs.readFile(onDisk('kept.txt'), 'utf8')).toBe('kept');
      }
    );

    it('refuses a body above the limit', async () => {
      const body = (async function* () {
        yield Buffer.from('{"content":"');
        yield Buffer.from('too long');
      })();
      await expect(parseJsonBody(Readable.from(body) as any, 15)).rejects.toMatchObject({
        status: 413,
      });
    });
  });

  it('never returns a pairing code and requires a locally approved workspace challenge', async () => {
    expect((await fetch(`${baseUrl}/api/v1/pairing/code`)).status).toBe(404);
    const submit = (body: object) =>
      fetch(`${baseUrl}/api/v1/pairing/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await submit({ code: '123456' })).status).toBe(400);
    expect((await submit({ challengeId: approvedChallenge })).status).toBe(400);
    expect(
      (await submit({ challengeId: '018d82aa-a302-7040-93ab-85393eff5e5d', workspaceId: 'ws-456' }))
        .status
    ).toBe(401);

    const res = await submit({ challengeId: approvedChallenge, workspaceId: 'ws-456' });
    expect(res.status).toBe(200);
    const grant = (await res.json()) as { token: string };
    const checkStatus = async (workspaceId?: string) => {
      const status = await fetch(`${baseUrl}/api/v1/pairing/status`, {
        headers: workspaceId
          ? { Authorization: `Bearer ${grant.token}`, 'X-Workspace-Id': workspaceId }
          : undefined,
      });
      return status.json();
    };
    expect(await checkStatus()).toMatchObject({ paired: false });
    expect(await checkStatus('ws-other')).toMatchObject({ paired: false });
    expect(await checkStatus('ws-456')).toMatchObject({ paired: true });
  });

  it('enforces strict CORS allowlist and omits Access-Control-Allow-Origin for disallowed origins', async () => {
    const allowedRes = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(allowedRes.headers.get('vary')).toContain('Origin');

    const evilPreflight = await fetch(`${baseUrl}/api/v1/files`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(evilPreflight.status).toBe(403);
    expect(evilPreflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(evilPreflight.headers.get('vary')).toContain('Origin');

    const evilGet = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(evilGet.status).toBe(403);
    expect(evilGet.headers.get('access-control-allow-origin')).toBeNull();

    // Respects RUNTIME_ALLOWED_ORIGINS override
    const prevOrigins = process.env.RUNTIME_ALLOWED_ORIGINS;
    process.env.RUNTIME_ALLOWED_ORIGINS = 'https://studio.covibe.dev';
    try {
      const customRes = await fetch(`${baseUrl}/health`, {
        headers: { Origin: 'https://studio.covibe.dev' },
      });
      expect(customRes.status).toBe(200);
      expect(customRes.headers.get('access-control-allow-origin')).toBe(
        'https://studio.covibe.dev'
      );
    } finally {
      if (prevOrigins === undefined) {
        delete process.env.RUNTIME_ALLOWED_ORIGINS;
      } else {
        process.env.RUNTIME_ALLOWED_ORIGINS = prevOrigins;
      }
    }
  });

  it('OPTIONS CORS preflight returns 204 No Content for allowlisted or non-browser callers', async () => {
    const res = await fetch(`${baseUrl}/api/v1/pairing/verify`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');
  });

  it('rejects unauthenticated, malformed, invalid, and expired bearer tokens with 401 across protected endpoints', async () => {
    const expiredToken = tokenManager.createLocalGrant(
      'ws-1',
      Date.now() - 60_000,
      async () => 'allowed'
    ).token;
    const otherTm = new TokenManager();
    const wrongSigToken = otherTm.createLocalGrant(
      'ws-1',
      Date.now() + 60_000,
      async () => 'allowed'
    ).token;

    const endpoints: Array<{ url: string; method: string; body?: string }> = [
      { url: `${baseUrl}/api/v1/files`, method: 'GET' },
      { url: `${baseUrl}/api/v1/files/content?path=README.md`, method: 'GET' },
      {
        url: `${baseUrl}/api/v1/exec`,
        method: 'POST',
        body: JSON.stringify({ cmd: 'node', args: ['--version'] }),
      },
      { url: `${baseUrl}/api/v1/exec/fake-id/kill`, method: 'POST' },
      {
        url: `${baseUrl}/api/v1/exec/fake-id/stdin`,
        method: 'POST',
        body: JSON.stringify({ input: 'hi' }),
      },
      {
        url: `${baseUrl}/api/v1/agent/run`,
        method: 'POST',
        body: JSON.stringify({ prompt: 'hi' }),
      },
      { url: `${baseUrl}/api/v1/changesets/cs-1/accept`, method: 'POST' },
    ];

    for (const ep of endpoints) {
      // Missing Authorization header
      const missingRes = await fetch(ep.url, {
        method: ep.method,
        headers: ep.body ? { 'Content-Type': 'application/json' } : undefined,
        body: ep.body,
      });
      expect(missingRes.status).toBe(401);

      // Malformed Authorization header
      const malformedRes = await fetch(ep.url, {
        method: ep.method,
        headers: {
          Authorization: 'Basic dXNlcjpwYXNz',
          ...(ep.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: ep.body,
      });
      expect(malformedRes.status).toBe(401);
    }

    // Wrong signature token
    const badSigRes = await fetch(`${baseUrl}/api/v1/files`, {
      headers: { Authorization: `Bearer ${wrongSigToken}` },
    });
    expect(badSigRes.status).toBe(401);

    // Expired token
    const expRes = await fetch(`${baseUrl}/api/v1/files`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    expect(expRes.status).toBe(401);
  });

  it('returns 403 Forbidden for a missing or mismatched workspace header', async () => {
    const scopedToken = tokenManager.createLocalGrant(
      'ws-alpha',
      Date.now() + 60_000,
      async () => 'allowed'
    ).token;

    const mismatchRes = await fetch(`${baseUrl}/api/v1/files`, {
      headers: {
        Authorization: `Bearer ${scopedToken}`,
        'X-Workspace-Id': 'ws-beta',
      },
    });
    expect(mismatchRes.status).toBe(403);
    const data = (await mismatchRes.json()) as Record<string, any>;
    expect(data.ok).toBe(false);
    expect(data.error).toContain('Workspace ID missing or mismatched');
    const missingScope = await fetch(`${baseUrl}/api/v1/files`, {
      headers: { Authorization: `Bearer ${scopedToken}` },
    });
    expect(missingScope.status).toBe(403);
  });

  it('GET /api/v1/files initializes workspace directory and seeds files once', async () => {
    const testWsId = `test-ws-${Date.now()}`;
    const res = await fetch(`${baseUrl}/api/v1/files`, {
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, any>;
    expect(data.ok).toBe(true);
    expect(Array.isArray(data.files)).toBe(true);

    const fileNames = data.files.map((f: any) => f.name);
    expect(fileNames).toContain('README.md');
    expect(fileNames).toContain('package.json');
    expect(fileNames).toContain('src');

    const delRes = await fetch(`${baseUrl}/api/v1/files?path=README.md`, {
      method: 'DELETE',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(delRes.status).toBe(200);

    const res2 = await fetch(`${baseUrl}/api/v1/files`, {
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    const data2 = (await res2.json()) as Record<string, any>;
    const fileNames2 = data2.files.map((f: any) => f.name);
    expect(fileNames2).not.toContain('README.md');

    await fs
      .rm(path.join(process.cwd(), '.workspaces', testWsId), { recursive: true, force: true })
      .catch(() => {});
  });

  it('rejects path traversal in X-Workspace-Id header across endpoints with 403', async () => {
    for (const badId of ['../../escape', '../secret', 'foo/bar', 'foo\\bar', '..']) {
      const filesRes = await fetch(`${baseUrl}/api/v1/files`, {
        headers: authHeaders({ 'X-Workspace-Id': badId }),
      });
      expect(filesRes.status).toBe(403);

      const execRes = await fetch(`${baseUrl}/api/v1/exec`, {
        method: 'POST',
        headers: authHeaders({
          'Content-Type': 'application/json',
          'X-Workspace-Id': badId,
        }),
        body: JSON.stringify({ cmd: 'node', args: ['--version'] }),
      });
      expect(execRes.status).toBe(403);

      const agentRes = await fetch(`${baseUrl}/api/v1/agent/run`, {
        method: 'POST',
        headers: authHeaders({
          'Content-Type': 'application/json',
          'X-Workspace-Id': badId,
        }),
        body: JSON.stringify({ prompt: 'Hello' }),
      });
      expect(agentRes.status).toBe(403);
    }
  });

  it('POST /api/v1/exec enforces @co-vibe/security command policy and rejects risky flags with 403', async () => {
    const testWsId = `test-ws-policy-${Date.now()}`;

    for (const badExec of [
      { cmd: 'sh', args: ['-c', 'echo pwned'] },
      { cmd: 'bash', args: ['-c', 'id'] },
      { cmd: 'node', args: ['-e', 'console.log(1)'] },
      { cmd: 'node', args: ['--eval=process.exit(1)'] },
      { cmd: 'npx', args: ['-c', 'whoami'] },
    ]) {
      const res = await fetch(`${baseUrl}/api/v1/exec`, {
        method: 'POST',
        headers: authHeaders({
          'Content-Type': 'application/json',
          'X-Workspace-Id': testWsId,
        }),
        body: JSON.stringify(badExec),
      });
      expect(res.status).toBe(403);
      const data = (await res.json()) as Record<string, any>;
      expect(data.error).toBe('POLICY_VIOLATION');
    }
  });

  it('POST /api/v1/exec routes through DockerManager + ProcessManager with secret redaction', async () => {
    const testWsId = `test-ws-sandbox-${Date.now()}`;
    const wsRoot = path.join(process.cwd(), '.workspaces', testWsId);

    const execRes = await fetch(`${baseUrl}/api/v1/exec`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'X-Workspace-Id': testWsId,
      }),
      body: JSON.stringify({
        cmd: 'node',
        args: ['--version'],
        cwd: '.',
      }),
    });

    expect(execRes.status).toBe(200);
    expect(execRes.headers.get('content-type')).toContain('application/x-ndjson');

    const text = await execRes.text();
    const lines = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

    const stdoutLine = lines.find((l: any) => l.stream === 'stdout');
    expect(stdoutLine).toBeDefined();
    expect(stdoutLine.chunk).toContain('[REDACTED_SECRET]');
    expect(stdoutLine.chunk).not.toContain('AIzaSy');
    expect(lines.some((l: any) => l.stream === 'exit' && l.exitCode === 0)).toBe(true);

    // Verify sandbox container was created with --network=none and CapDrop ALL
    const containerConfig = sandboxMocks.spawnedContainerConfigs.find((c) =>
      c.Env?.includes(`WORKSPACE_ID=${testWsId}`)
    );
    expect(containerConfig).toBeDefined();
    expect(containerConfig.NetworkDisabled).toBe(true);
    expect(containerConfig.HostConfig.NetworkMode).toBe('none');
    expect(containerConfig.HostConfig.CapDrop).toContain('ALL');
    expect(containerConfig.User).toBe('10001');

    await fs.rm(wsRoot, { recursive: true, force: true }).catch(() => {});
  });

  it('POST /api/v1/agent/run rejects missing prompt with 400 Bad Request', async () => {
    const res = await fetch(`${baseUrl}/api/v1/agent/run`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const data = (await res.json()) as any;
    expect(data.ok).toBe(false);
  });

  it('POST /api/v1/agent/run executes agent and streams NDJSON progress events', async () => {
    process.env.AI_PROVIDER = 'mock';
    const testWsId = `test-ws-agent-${Date.now()}`;

    const res = await fetch(`${baseUrl}/api/v1/agent/run`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'X-Workspace-Id': testWsId,
      }),
      body: JSON.stringify({ prompt: 'Create a greeting file' }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');

    const text = await res.text();
    const lines = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

    expect(lines.length).toBeGreaterThan(0);
    const states = lines.map((l: any) => l.state);
    expect(states).toContain('PLANNING');
    expect(states).toContain('EXECUTING');
    expect(states).toContain('SUCCESS');

    await fs
      .rm(path.join(process.cwd(), '.workspaces', testWsId), { recursive: true, force: true })
      .catch(() => {});
  });

  it('revalidates an issued runtime grant and denies protected requests when access is revoked or unavailable', async () => {
    const workspace = 'fixture-revocation-' + Date.now();
    try {
      let access: 'allowed' | 'revoked' | 'unavailable' = 'allowed';
      const grant = tokenManager.createLocalGrant(
        workspace,
        Date.now() + 60000,
        async () => access
      );
      const headers = { Authorization: `Bearer ${grant.token}`, 'X-Workspace-Id': workspace };
      expect((await fetch(`${baseUrl}/api/v1/files`, { headers })).status).toBe(200);
      access = 'unavailable';
      expect((await fetch(`${baseUrl}/api/v1/files`, { headers })).status).toBe(503);
      access = 'allowed';
      expect((await fetch(`${baseUrl}/api/v1/files`, { headers })).status).toBe(200);
      access = 'revoked';
      expect((await fetch(`${baseUrl}/api/v1/files`, { headers })).status).toBe(403);
      expect((await fetch(`${baseUrl}/api/v1/files`, { headers })).status).toBe(401);
      expect(
        await (await fetch(`${baseUrl}/api/v1/pairing/status`, { headers })).json()
      ).toMatchObject({ paired: false });
    } finally {
      await fs.rm(path.join(process.cwd(), '.workspaces', workspace), {
        recursive: true,
        force: true,
      });
    }
  });

  it.each([false, true])(
    'blocks agent commands and excludes protected context (Git: %s)',
    async (isGit) => {
      const { MockAIProvider } = await import('@co-vibe/agent');
      const id = 'ws-agent-protected-' + Date.now();
      const root = path.join(process.cwd(), '.workspaces', id);
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(path.join(root, '.env'), 'fixture confidential marker');
      if (isGit) {
        const { execFile } = await import('node:child_process');
        const { promisify } = await import('node:util');
        const git = promisify(execFile);
        for (const args of [
          ['init'],
          ['config', 'user.name', 'Release fixture'],
          ['config', 'user.email', 'fixture@example.invalid'],
          ['add', '-f', '.env'],
          ['commit', '-m', 'fixture'],
        ])
          await git('git', args, { cwd: root });
      }
      const before = sandboxMocks.spawnedExecCmds.length;
      const terminal = vi.spyOn(sandboxMocks.dockerManager, 'ensureWorkspaceContainer');
      const generate = vi
        .spyOn(MockAIProvider.prototype, 'generate')
        .mockResolvedValueOnce({
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'read',
                type: 'function',
                function: { name: 'read_file', arguments: JSON.stringify({ path: '.env' }) },
              },
              {
                id: 'exec',
                type: 'function',
                function: {
                  name: 'run_command',
                  arguments: JSON.stringify({ command: 'node', args: ['--version'] }),
                },
              },
            ],
          },
          finishReason: 'tool_calls',
        })
        .mockResolvedValueOnce({
          message: { role: 'assistant', content: 'Finished review' },
          finishReason: 'stop',
        });
      try {
        process.env.AI_PROVIDER = 'mock';
        const response = await fetch(`${baseUrl}/api/v1/agent/run`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json', 'X-Workspace-Id': id }),
          body: JSON.stringify({ prompt: 'fixture confidential marker' }),
        });
        expect(response.status).toBe(200);
        // The person sees no question, so the progress has to say why nothing ran.
        expect(await response.text()).toContain(
          isGit ? 'the workspace has a protected file' : 'need a Git repository'
        );
        const first = generate.mock.calls[0][0];
        expect(first.messages[0].content).not.toContain('fixture confidential marker');
        const returned = generate.mock.calls[1][0].messages
          .filter((message) => message.role === 'tool')
          .map((message) => message.content)
          .join('\n');
        expect(returned).toContain('PROTECTED_WORKSPACE_FILE');
        expect(returned).toContain(isGit ? 'AGENT_PROTECTED_CONTEXT' : 'AGENT_ISOLATION_REQUIRED');
        expect(sandboxMocks.spawnedExecCmds).toHaveLength(before);
        // The agent does not get the sandbox of a person's terminal instead.
        expect(terminal).not.toHaveBeenCalled();
      } finally {
        terminal.mockRestore();
        generate.mockRestore();
        await fs.rm(root, { recursive: true, force: true });
      }
    },
    20000
  );

  it('treats every spelling of a workspace UUID as one runtime workspace', async () => {
    const id = 'abcdef01-1111-4111-8111-' + Date.now().toString(16).padStart(12, 'a');
    const root = path.join(process.cwd(), '.workspaces', id);
    try {
      const grant = tokenManager.createLocalGrant(
        id.toUpperCase(),
        Date.now() + 60000,
        async () => 'allowed'
      );
      const request = async (endpoint: string, workspaceId: string) =>
        fetch(baseUrl + endpoint, {
          headers: { Authorization: `Bearer ${grant.token}`, 'X-Workspace-Id': workspaceId },
        });
      for (const spelling of [id, id.toUpperCase()]) {
        expect((await request('/api/v1/files', spelling)).status).toBe(200);
        expect(await (await request('/api/v1/pairing/status', spelling)).json()).toMatchObject({
          paired: true,
        });
      }
      const other = id.replace('abcdef01', 'abcdef02');
      expect((await request('/api/v1/files', other)).status).toBe(403);
      expect((await request('/api/v1/files', `{${id}}`)).status).toBe(403);
      // Folder names are case-sensitive on Linux, so two spellings would be two folders.
      const folders = await fs.readdir(path.dirname(root));
      expect(folders.filter((name) => name.toLowerCase() === id)).toEqual([id]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('POST /api/v1/agent/run accepts optional visual snapshot image and passes to agent', async () => {
    process.env.AI_PROVIDER = 'mock';
    const testWsId = `test-ws-agent-vision-${Date.now()}`;

    const res = await fetch(`${baseUrl}/api/v1/agent/run`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'X-Workspace-Id': testWsId,
      }),
      body: JSON.stringify({
        prompt: 'Fix button alignment in this screenshot',
        image: {
          mimeType: 'image/png',
          base64:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        },
      }),
    });

    expect(res.status).toBe(200);
    const text = await res.text();
    const lines = text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

    expect(lines.length).toBeGreaterThan(0);
    const visualEvent = lines.find((l: any) => l.stepName === 'Visual Context');
    expect(visualEvent).toBeDefined();
    expect(visualEvent.image?.mimeType).toBe('image/png');
    expect(visualEvent.image?.base64).toBeDefined();

    await fs
      .rm(path.join(process.cwd(), '.workspaces', testWsId), { recursive: true, force: true })
      .catch(() => {});
  });

  it('handles changeset endpoints: missing changesets fail, accept saves, and reject discards', async () => {
    const { pendingChangeSets } = await import('../src/server/pairingServer.js');
    const testWsId = `test-ws-cs-${Date.now()}`;
    const wsRoot = path.join(process.cwd(), '.workspaces', testWsId);
    await fs.mkdir(wsRoot, { recursive: true });

    const changeSetId = `cs-test-${Date.now()}`;
    const missingRes = await fetch(`${baseUrl}/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(missingRes.status).toBe(404);

    await fs.mkdir(path.join(wsRoot, 'src'), { recursive: true });
    await fs.writeFile(path.join(wsRoot, 'src/staged.ts'), '// empty');
    pendingChangeSets.set(changeSetId, {
      id: changeSetId,
      filePath: 'src/staged.ts',
      originalContent: '// empty',
      modifiedContent: 'export const staged = true;',
      workspaceRoot: wsRoot,
      createdAt: Date.now(),
    });

    for (const [method, suffix] of [
      ['GET', ''],
      ['POST', '/accept'],
      ['POST', '/reject'],
    ]) {
      const crossWorkspace = await fetch(`${baseUrl}/api/v1/changesets/${changeSetId}${suffix}`, {
        method,
        headers: authHeaders({ 'X-Workspace-Id': 'ws-other' }),
      });
      expect(crossWorkspace.status).toBe(404);
    }
    expect(pendingChangeSets.has(changeSetId)).toBe(true);

    const getRes = await fetch(`${baseUrl}/api/v1/changesets/${changeSetId}`, {
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(getRes.status).toBe(200);
    const getData = (await getRes.json()) as Record<string, any>;
    expect(getData.ok).toBe(true);
    expect(getData.changeset.filePath).toBe('src/staged.ts');

    const acceptRes = await fetch(`${baseUrl}/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(acceptRes.status).toBe(200);
    const acceptData = (await acceptRes.json()) as Record<string, any>;
    expect(acceptData.status).toBe('accepted');

    const writtenContent = await fs.readFile(path.join(wsRoot, 'src/staged.ts'), 'utf8');
    expect(writtenContent).toBe('export const staged = true;');
    expect(pendingChangeSets.has(changeSetId)).toBe(false);
    const duplicate = await fetch(`${baseUrl}/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    // The answer comes from the journal. The files are not touched again.
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ status: 'accepted' });
    expect(await fs.readFile(path.join(wsRoot, 'src/staged.ts'), 'utf8')).toBe(writtenContent);
    // `// empty` is the text that the change was made for, so applying it again would work there.
    for (const text of ['// a later edit', '// empty']) {
      await fs.writeFile(path.join(wsRoot, 'src/staged.ts'), text);
      for (const [action, status] of [
        ['accept', 200],
        ['reject', 409],
      ]) {
        const repeated = await fetch(`${baseUrl}/api/v1/changesets/${changeSetId}/${action}`, {
          method: 'POST',
          headers: authHeaders({ 'X-Workspace-Id': testWsId }),
        });
        expect(repeated.status).toBe(status);
        expect(await fs.readFile(path.join(wsRoot, 'src/staged.ts'), 'utf8')).toBe(text);
      }
    }
    await fs.writeFile(path.join(wsRoot, 'src/staged.ts'), writtenContent);

    const staleId = 'stale-' + changeSetId;
    const stagedFile = path.join(wsRoot, 'src/staged.ts');
    pendingChangeSets.set(staleId, {
      id: staleId,
      filePath: 'src/staged.ts',
      originalExists: true,
      originalContent: writtenContent,
      modifiedContent: 'agent edit',
      workspaceRoot: wsRoot,
      createdAt: Date.now(),
    });
    const partialUnsupported = await fetch(`${baseUrl}/api/v1/changesets/${staleId}/accept`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId, 'Content-Type': 'application/json' }),
      body: JSON.stringify({ acceptedHunks: ['synthetic'] }),
    });
    expect(partialUnsupported.status).toBe(409);
    expect(await fs.readFile(stagedFile, 'utf8')).toBe(writtenContent);
    await fs.writeFile(stagedFile, 'new human edit');
    const stale = await fetch(`${baseUrl}/api/v1/changesets/${staleId}/accept`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ status: 'conflicted' });
    expect(await fs.readFile(stagedFile, 'utf8')).toBe('new human edit');
    expect(pendingChangeSets.has(staleId)).toBe(true);
    pendingChangeSets.delete(staleId);
    const sensitiveId = 'protected-' + changeSetId;
    pendingChangeSets.set(sensitiveId, {
      id: sensitiveId,
      filePath: '.env',
      originalContent: '',
      modifiedContent: 'FIXTURE_SECRET=do-not-return',
      workspaceRoot: wsRoot,
      createdAt: Date.now(),
    });
    const protectedResponse = await fetch(`${baseUrl}/api/v1/changesets/${sensitiveId}`, {
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(protectedResponse.status).toBe(403);
    expect(await protectedResponse.text()).not.toContain('FIXTURE_SECRET');
    pendingChangeSets.delete(sensitiveId);

    const rejectId = `cs-reject-${Date.now()}`;
    pendingChangeSets.set(rejectId, {
      id: rejectId,
      filePath: 'src/rejected.ts',
      originalContent: '',
      modifiedContent: 'do not save',
      workspaceRoot: wsRoot,
      createdAt: Date.now(),
    });

    const rejectRes = await fetch(`${baseUrl}/api/v1/changesets/${rejectId}/reject`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(rejectRes.status).toBe(200);
    expect(pendingChangeSets.has(rejectId)).toBe(false);

    const exists = await fs
      .access(path.join(wsRoot, 'src/rejected.ts'))
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);

    await fs.rm(wsRoot, { recursive: true, force: true }).catch(() => {});
  });

  it('PUT /api/v1/files/content saves files in subdirectories without path doubling when X-Workspace-Id is set', async () => {
    const testWsId = `ws-${Date.now()}`;
    const wsRoot = path.join(process.cwd(), '.workspaces', testWsId);
    await fs.mkdir(wsRoot, { recursive: true });

    const prevWsRoot = process.env.WORKSPACE_ROOT;
    process.env.WORKSPACE_ROOT = wsRoot;

    try {
      const putRes = await fetch(`${baseUrl}/api/v1/files/content?path=src/index.html`, {
        method: 'PUT',
        headers: authHeaders({
          'Content-Type': 'application/json',
          'X-Workspace-Id': testWsId,
        }),
        body: JSON.stringify({ content: '<h1>Hello World</h1>' }),
      });

      expect(putRes.status).toBe(200);
      const putData = (await putRes.json()) as Record<string, any>;
      expect(putData.ok).toBe(true);

      const filePath = path.join(wsRoot, 'src', 'index.html');
      const content = await fs.readFile(filePath, 'utf8');
      expect(content).toBe('<h1>Hello World</h1>');
    } finally {
      if (prevWsRoot === undefined) {
        delete process.env.WORKSPACE_ROOT;
      } else {
        process.env.WORKSPACE_ROOT = prevWsRoot;
      }
      await fs.rm(wsRoot, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('POST /api/v1/exec/:id/stdin and /kill route through ProcessManager lifecycle', async () => {
    const testWsId = `test-ws-exec-kill-${Date.now()}`;
    const wsRoot = path.join(process.cwd(), '.workspaces', testWsId);
    await fs.mkdir(wsRoot, { recursive: true });

    const execRes = await fetch(`${baseUrl}/api/v1/exec`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'X-Workspace-Id': testWsId,
      }),
      body: JSON.stringify({
        cmd: 'node',
        args: ['long-running.js'],
        cwd: '.',
      }),
    });

    expect(execRes.status).toBe(200);
    expect(execRes.body).not.toBeNull();

    const reader = execRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let executionId = '';

    while (!executionId) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const parsed = JSON.parse(line);
        if (parsed.executionId) {
          executionId = parsed.executionId;
          break;
        }
      }
    }

    expect(executionId).toBeTruthy();

    for (const action of ['stdin', 'kill']) {
      const crossWorkspace = await fetch(`${baseUrl}/api/v1/exec/${executionId}/${action}`, {
        method: 'POST',
        headers: authHeaders({ 'X-Workspace-Id': 'ws-other', 'Content-Type': 'application/json' }),
        body: JSON.stringify({ input: 'different workspace' }),
      });
      expect(crossWorkspace.status).toBe(404);
    }

    // Write stdin through container exec stream
    const stdinRes = await fetch(`${baseUrl}/api/v1/exec/${executionId}/stdin`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json', 'X-Workspace-Id': testWsId }),
      body: JSON.stringify({ input: 'hello sandbox' }),
    });
    expect(stdinRes.status).toBe(200);
    expect(sandboxMocks.stdinWrites).toContain('hello sandbox\n');

    // Terminate the running sandbox process via kill endpoint
    const killRes = await fetch(`${baseUrl}/api/v1/exec/${executionId}/kill`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(killRes.status).toBe(200);
    const killData = (await killRes.json()) as Record<string, any>;
    expect(killData.ok).toBe(true);
    expect(killData.message).toBe('Process terminated');

    while (true) {
      const { done } = await reader.read();
      if (done) break;
    }

    const killAgainRes = await fetch(`${baseUrl}/api/v1/exec/${executionId}/kill`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(killAgainRes.status).toBe(404);

    await fs.rm(wsRoot, { recursive: true, force: true }).catch(() => {});
  });

  it('does not say that a process was terminated if Docker did not confirm it (BUG-044)', async () => {
    const { processManager } = sandboxMocks;
    const known = vi
      .spyOn(processManager, 'getProcess')
      .mockReturnValue({ workspaceId: defaultWorkspace } as any);
    const kill = vi.spyOn(processManager, 'killProcess').mockResolvedValue(false);
    try {
      const response = await fetch(`${baseUrl}/api/v1/exec/some-process/kill`, {
        method: 'POST',
        headers: authHeaders({ 'X-Workspace-Id': defaultWorkspace }),
      });
      expect(response.status).toBe(504);
      expect(await response.json()).toEqual({
        ok: false,
        error: 'Docker did not confirm that the process stopped. It may still be running.',
      });
    } finally {
      known.mockRestore();
      kill.mockRestore();
    }
  });

  it('aborted POST /api/v1/exec stream terminates the sandboxed process cleanly', async () => {
    const testWsId = `test-ws-exec-abort-${Date.now()}`;
    const wsRoot = path.join(process.cwd(), '.workspaces', testWsId);
    await fs.mkdir(wsRoot, { recursive: true });

    const abortController = new AbortController();
    const execRes = await fetch(`${baseUrl}/api/v1/exec`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'application/json',
        'X-Workspace-Id': testWsId,
      }),
      body: JSON.stringify({
        cmd: 'node',
        args: ['long-running.js'],
        cwd: '.',
      }),
      signal: abortController.signal,
    });

    const reader = execRes.body!.getReader();
    const decoder = new TextDecoder();
    let executionId = '';
    while (!executionId) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const line of chunk.split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.executionId) {
            executionId = parsed.executionId;
            break;
          }
        } catch {
          // Wait for full JSON line
        }
      }
    }

    expect(executionId).toBeTruthy();

    abortController.abort();
    await reader.cancel().catch(() => {});

    await new Promise((r) => setTimeout(r, 100));

    const killRes = await fetch(`${baseUrl}/api/v1/exec/${executionId}/kill`, {
      method: 'POST',
      headers: authHeaders({ 'X-Workspace-Id': testWsId }),
    });
    expect(killRes.status).toBe(404);

    await fs.rm(wsRoot, { recursive: true, force: true }).catch(() => {});
  });

  it(
    'uses Git worktree isolation for agent edits, emits real hunks, and returns 409 on 3-way conflict without corrupting workspace',
    { timeout: 15000 },
    async () => {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const execFileAsync = promisify(execFile);

      const testWsId = `test-ws-wt-${Date.now()}`;
      const wsRoot = path.join(process.cwd(), '.workspaces', testWsId);
      await fs.mkdir(wsRoot, { recursive: true });

      await execFileAsync('git', ['init'], { cwd: wsRoot });
      await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: wsRoot });
      await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: wsRoot });
      await execFileAsync('git', ['config', 'core.autocrlf', 'false'], { cwd: wsRoot });

      const initialContent =
        [
          'line 1',
          'line 2',
          'line 3',
          'line 4',
          'line 5',
          'line 6',
          'line 7',
          'line 8',
          'line 9',
          'line 10',
        ].join('\n') + '\n';

      await fs.writeFile(path.join(wsRoot, 'app.ts'), initialContent);
      await execFileAsync('git', ['add', '.'], { cwd: wsRoot });
      await execFileAsync('git', ['commit', '-m', 'base commit'], { cwd: wsRoot });
      const baseSha = (
        await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: wsRoot })
      ).stdout.trim();

      // Create a mock agent-staged changeset via worktree patch (two separate hunks)
      const { GitWorktreeManager, extractPatchHunkIds } = await import('@co-vibe/git');
      const { pendingChangeSets } = await import('../src/server/pairingServer.js');
      const os = await import('node:os');
      const wtDir = path.join(os.tmpdir(), `wt-pairing-test-${Date.now()}`);
      const wtMgr = new GitWorktreeManager(wsRoot);
      await wtMgr.createWorktree(baseSha, wtDir);

      const agentContent =
        [
          'line 1 agent',
          'line 2',
          'line 3',
          'line 4',
          'line 5',
          'line 6',
          'line 7',
          'line 8',
          'line 9',
          'line 10 agent',
        ].join('\n') + '\n';
      await fs.writeFile(path.join(wtDir, 'app.ts'), agentContent);
      const patch = (await wtMgr.generatePatch(wtDir, baseSha)).replace(/\r\n/g, '\n') + '\n';
      const hunks = extractPatchHunkIds(patch);
      expect(hunks).toHaveLength(2);
      await wtMgr.removeWorktree(wtDir);

      // Partial hunk acceptance writes only Hunk 1 cleanly
      const partialId = `cs-partial-${Date.now()}`;
      pendingChangeSets.set(partialId, {
        id: partialId,
        filePath: 'app.ts',
        originalContent: initialContent,
        modifiedContent: agentContent,
        workspaceRoot: wsRoot,
        baseRevision: baseSha,
        patch,
        changedFiles: ['app.ts'],
        hunks,
        createdAt: Date.now(),
      });

      const partialRes = await fetch(`${baseUrl}/api/v1/changesets/${partialId}/accept`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json', 'X-Workspace-Id': testWsId }),
        body: JSON.stringify({ acceptedHunks: [hunks[0]] }),
      });
      expect(partialRes.status).toBe(200);
      const afterPartial = (await fs.readFile(path.join(wsRoot, 'app.ts'), 'utf8')).replace(
        /\r\n/g,
        '\n'
      );
      expect(afterPartial).toContain('line 1 agent');
      expect(afterPartial).toContain('line 10\n');
      expect(afterPartial).not.toContain('line 10 agent');

      // Now simulate human commit conflicting with line 1, and accept full patch -> expect 409 Conflict
      const humanContent = initialContent.replace('line 1\n', 'line 1 human\n');
      await fs.writeFile(path.join(wsRoot, 'app.ts'), humanContent);
      await execFileAsync('git', ['add', 'app.ts'], { cwd: wsRoot });
      await execFileAsync('git', ['commit', '-m', 'human edit line 1'], { cwd: wsRoot });

      const conflictId = `cs-conflict-${Date.now()}`;
      pendingChangeSets.set(conflictId, {
        id: conflictId,
        filePath: 'app.ts',
        originalContent: initialContent,
        modifiedContent: agentContent,
        workspaceRoot: wsRoot,
        baseRevision: baseSha,
        patch,
        changedFiles: ['app.ts'],
        hunks,
        createdAt: Date.now(),
      });

      const conflictRes = await fetch(`${baseUrl}/api/v1/changesets/${conflictId}/accept`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json', 'X-Workspace-Id': testWsId }),
        body: JSON.stringify({ acceptedHunks: hunks }),
      });
      expect(conflictRes.status).toBe(409);
      const conflictBody = (await conflictRes.json()) as Record<string, any>;
      expect(conflictBody.status).toBe('conflicted');

      // Workspace file remains clean (no conflict markers)
      const afterConflict = (await fs.readFile(path.join(wsRoot, 'app.ts'), 'utf8')).replace(
        /\r\n/g,
        '\n'
      );
      expect(afterConflict).toBe(humanContent);
      expect(afterConflict).not.toContain('<<<<<<<');

      await fs.rm(wsRoot, { recursive: true, force: true }).catch(() => {});
    }
  );
});
