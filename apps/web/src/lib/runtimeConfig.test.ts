// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RUNTIME_URL,
  clearRuntimeGrants,
  fetchRuntime,
  pairWithRuntime,
  readRuntimeStatus,
  forgetRuntimeGrant,
} from './runtimeConfig.js';

const workspaceId = 'ws-1';
const challengeId = '018d82aa-a302-7040-93ab-85393eff5e5c';
const identity = { runtimeId: 'rt-1', publicKey: 'A'.repeat(87) };

function mockPairing(expiresAt = Date.now() + 60_000) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ ...identity, paired: false }))
    .mockResolvedValueOnce(Response.json({ workspaceId, challengeId, code: '012345', expiresAt }))
    .mockResolvedValueOnce(
      Response.json({ ok: true, token: 'local-grant', runtimeId: identity.runtimeId, expiresAt })
    );
}

describe('Runtime browser pairing', () => {
  beforeEach(clearRuntimeGrants);
  afterEach(() => vi.restoreAllMocks());

  it('requests a Worker challenge after explicit pairing and sends only the challenge identifier to loopback', async () => {
    const fetchMock = mockPairing();
    const showCode = vi.fn();
    await pairWithRuntime(workspaceId, 'user-session', showCode, new AbortController().signal);
    expect(showCode).toHaveBeenCalledWith({ code: '012345', expiresAt: expect.any(Number) });
    expect(fetchMock.mock.calls[1]).toMatchObject([
      '/api/v1/workspaces/ws-1/runtime/pairing',
      { headers: { Authorization: 'Bearer user-session' }, body: JSON.stringify(identity) },
    ]);
    expect(fetchMock.mock.calls[2]).toMatchObject([
      `${RUNTIME_URL}/api/v1/pairing/verify`,
      { body: JSON.stringify({ challengeId, workspaceId }) },
    ]);

    fetchMock.mockImplementation(async () => new Response(null, { status: 200 }));
    await fetchRuntime('/api/v1/files', {}, workspaceId);
    await fetchRuntime('/api/v1/files', {}, 'ws-2');
    const ownHeaders = new Headers(fetchMock.mock.calls[3][1]?.headers);
    const otherHeaders = new Headers(fetchMock.mock.calls[4][1]?.headers);
    expect(ownHeaders.get('Authorization')).toBe('Bearer local-grant');
    expect(ownHeaders.get('X-Workspace-Id')).toBe(workspaceId);
    expect(otherHeaders.get('Authorization')).toBeNull();
    expect(otherHeaders.get('X-Workspace-Id')).toBe('ws-2');
  });

  it('never auto-pairs on 401 and discards rejected grants', async () => {
    const fetchMock = mockPairing();
    await pairWithRuntime(workspaceId, 'user-session', vi.fn(), new AbortController().signal);
    fetchMock.mockClear().mockImplementation(async () => new Response(null, { status: 401 }));
    expect((await fetchRuntime('/api/v1/files', {}, workspaceId)).status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await fetchRuntime('/api/v1/files', {}, workspaceId);
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Authorization')).toBeNull();
  });

  it('does not send an expired grant or a grant from the previous browser session', async () => {
    const expiresAt = Date.now() + 60_000;
    const fetchMock = mockPairing(expiresAt);
    await pairWithRuntime(workspaceId, 'user-session', vi.fn(), new AbortController().signal);
    fetchMock.mockImplementation(async () => new Response(null, { status: 200 }));
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('Authorization')).toBeNull();
    const time = vi.spyOn(Date, 'now').mockReturnValue(expiresAt);
    await fetchRuntime('/api/v1/files', {}, workspaceId);
    expect(new Headers(fetchMock.mock.calls[3][1]?.headers).get('Authorization')).toBeNull();
    time.mockRestore();
    clearRuntimeGrants();
    await fetchRuntime('/api/v1/files', {}, workspaceId);
    expect(new Headers(fetchMock.mock.calls[4][1]?.headers).get('Authorization')).toBeNull();
  });
  it('confirms only the daemon status for the active workspace grant and forgets that grant on disconnect', async () => {
    const mock = mockPairing();
    await pairWithRuntime(workspaceId, 'user-session', vi.fn(), new AbortController().signal);
    mock.mockImplementation(async (url) =>
      String(url).endsWith('/health')
        ? Response.json({ service: 'local-runtime', status: 'ok', version: '0.1.0' })
        : Response.json({ ...identity, paired: true })
    );
    const signal = new AbortController().signal;
    expect(await readRuntimeStatus(workspaceId, signal)).toMatchObject({
      status: 'paired',
      version: '0.1.0',
      runtimeId: 'rt-1',
    });
    expect(await readRuntimeStatus('ws-other', signal)).toMatchObject({ status: 'unpaired' });
    forgetRuntimeGrant(workspaceId);
    expect(await readRuntimeStatus(workspaceId, signal)).toMatchObject({ status: 'unpaired' });
  });
  it('BUG-103: says when the browser blocks the connection, and only then', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    const read = async (query?: (descriptor: { name: string }) => Promise<{ state: string }>) => {
      vi.stubGlobal('navigator', query ? { permissions: { query } } : {});
      return (await readRuntimeStatus(workspaceId, new AbortController().signal)).detail;
    };
    try {
      expect(await read(async () => ({ state: 'denied' }))).toMatch(
        /browser blocks the connection/
      );
      // An older browser knows only one of the names, and throws for the other one.
      const oneName = async ({ name }: { name: string }) => {
        if (name !== 'local-network-access') throw new TypeError('Unknown permission');
        return { state: 'denied' };
      };
      expect(await read(oneName)).toMatch(/browser blocks the connection/);
      expect(await read(async () => ({ state: 'granted' }))).toMatch(/Check that it is running/);
      expect(await read()).toMatch(/Check that it is running/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('BUG-099: waits for a slow confirmation, and never calls a missing one a refusal', async () => {
    const mock = mockPairing();
    await pairWithRuntime(workspaceId, 'user-session', vi.fn(), new AbortController().signal);
    vi.useFakeTimers();
    try {
      const answerAfter = (ms: number, answer: () => Response) =>
        mock.mockImplementation((url, init) =>
          String(url).endsWith('/health')
            ? Promise.resolve(Response.json({ service: 'local-runtime', status: 'ok' }))
            : new Promise((resolve, reject) => {
                setTimeout(() => resolve(answer()), ms);
                init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
              })
        );
      const read = async () => {
        const status = readRuntimeStatus(workspaceId, new AbortController().signal);
        await vi.advanceTimersByTimeAsync(20_000);
        return status;
      };
      answerAfter(8_000, () => Response.json({ ...identity, paired: true }));
      expect(await read()).toMatchObject({ status: 'paired' });
      answerAfter(60_000, () => Response.json({ ...identity, paired: true }));
      expect(await read()).toMatchObject({ status: 'unpaired', unconfirmed: true });
      answerAfter(10, () => Response.json({ ...identity, paired: false }, { status: 503 }));
      expect(await read()).toMatchObject({ status: 'unpaired', unconfirmed: true });
      // A clear refusal is not "unconfirmed".
      answerAfter(10, () => Response.json({ ...identity, paired: false }));
      expect((await read()).unconfirmed).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
  it('rejects duplicate, expired and stale account pairing requests', async () => {
    let verify!: (response: Response) => void;
    const mock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(
        Response.json({ workspaceId, challengeId, code: '012345', expiresAt: Date.now() + 60000 })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            verify = resolve;
          })
      );
    const active = pairWithRuntime(
      workspaceId,
      'user-session',
      vi.fn(),
      new AbortController().signal
    );
    await vi.waitFor(() => expect(verify).toBeDefined());
    await expect(
      pairWithRuntime(workspaceId, 'user-session', vi.fn(), new AbortController().signal)
    ).rejects.toThrow(/already in progress/);
    clearRuntimeGrants();
    verify(
      Response.json({
        ok: true,
        token: 'old-grant',
        runtimeId: 'rt-1',
        expiresAt: Date.now() + 60000,
      })
    );
    await expect(active).rejects.toBeDefined();
    mock
      .mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(
        Response.json({ workspaceId, challengeId, code: '012345', expiresAt: Date.now() - 1 })
      );
    const shown = vi.fn();
    await expect(
      pairWithRuntime(workspaceId, 'new-session', shown, new AbortController().signal)
    ).rejects.toThrow(/expired/);
    expect(shown).not.toHaveBeenCalled();
  });
  it('times out a stalled setup request without publishing a code or a grant', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            });
          })
      );
      const shown = vi.fn();
      const operation = pairWithRuntime(
        workspaceId,
        'user-session',
        shown,
        new AbortController().signal
      );
      const rejected = expect(operation).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(15000);
      await rejected;
      expect(shown).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
