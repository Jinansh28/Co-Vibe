// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  RUNTIME_URL,
  getRuntimeToken,
  setRuntimeToken,
  pairWithRuntime,
  fetchRuntime,
} from './runtimeConfig.js';

describe('runtimeConfig token & pairing helpers', () => {
  beforeEach(() => {
    setRuntimeToken(null);
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('stores and retrieves runtime bearer token', () => {
    expect(getRuntimeToken()).toBeNull();
    setRuntimeToken('jwt-token-abc');
    expect(getRuntimeToken()).toBe('jwt-token-abc');
    expect(localStorage.getItem('co_vibe_runtime_token')).toBe('jwt-token-abc');
  });

  it('pairs with runtime using code and verify endpoints', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, code: '123456', expiresAt: Date.now() + 60000 }), {
          status: 200,
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, token: 'paired-jwt-token' }), { status: 200 })
      );

    const token = await pairWithRuntime(undefined, 'ws-1');
    expect(token).toBe('paired-jwt-token');
    expect(getRuntimeToken()).toBe('paired-jwt-token');
    expect(fetchSpy).toHaveBeenNthCalledWith(1, `${RUNTIME_URL}/api/v1/pairing/code`);
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      `${RUNTIME_URL}/api/v1/pairing/verify`,
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('fetchRuntime attaches bearer token and auto-pairs once on 401', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false }), { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, code: '654321' }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, token: 'fresh-jwt' }), { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, files: [] }), { status: 200 })
      );

    const res = await fetchRuntime('/api/v1/files', {}, 'ws-auto');
    expect(res.status).toBe(200);
    expect(getRuntimeToken()).toBe('fresh-jwt');
    expect(fetchSpy).toHaveBeenLastCalledWith(
      `${RUNTIME_URL}/api/v1/files`,
      expect.objectContaining({
        headers: {
          'X-Workspace-Id': 'ws-auto',
          Authorization: 'Bearer fresh-jwt',
        },
      })
    );
  });

  it('handles storage reads/errors, concurrent pairing dedup, failed pairing, and full URL fetchRuntime', async () => {
    localStorage.setItem('co_vibe_runtime_token', 'persisted-tok');
    expect(getRuntimeToken()).toBe('persisted-tok');

    setRuntimeToken(null);
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    expect(getRuntimeToken()).toBeNull();
    setRuntimeToken('mem-only');
    expect(getRuntimeToken()).toBe('mem-only');
    getItemSpy.mockRestore();
    setItemSpy.mockRestore();
    setRuntimeToken(null);

    // Failed code response -> null
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(new Response('err', { status: 500 }));
    expect(await pairWithRuntime()).toBeNull();

    // Missing code JSON -> null
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false }), { status: 200 })
    );
    expect(await pairWithRuntime()).toBeNull();

    // Verify failure -> null
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(new Response('bad code', { status: 403 }));
    expect(await pairWithRuntime('999999')).toBeNull();

    // Verify malformed response + network exception -> null
    vi.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false }), { status: 200 })
    );
    expect(await pairWithRuntime('999999')).toBeNull();

    vi.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('network down'));
    expect(await pairWithRuntime('999999')).toBeNull();

    // Concurrent calls share promise, and full URL + 401 when auto-pair fails keeps original 401
    let resolveFetch!: (val: Response) => void;
    const deferred = new Promise<Response>((r) => {
      resolveFetch = r;
    });
    vi.spyOn(global, 'fetch').mockReturnValueOnce(deferred as any);
    const p1 = pairWithRuntime('111222');
    const p2 = pairWithRuntime('111222');
    resolveFetch(new Response('bad', { status: 400 }));
    expect(await Promise.all([p1, p2])).toEqual([null, null]);

    vi.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('unauth', { status: 401 }))
      .mockResolvedValueOnce(new Response('no code', { status: 503 }));
    const failRes = await fetchRuntime('http://127.0.0.1:7890/health');
    expect(failRes.status).toBe(401);
  });
});
