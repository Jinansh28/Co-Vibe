// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNTIME_URL, clearRuntimeGrants, fetchRuntime, pairWithRuntime } from './runtimeConfig.js';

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
    expect(showCode).toHaveBeenCalledWith('012345');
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
});
