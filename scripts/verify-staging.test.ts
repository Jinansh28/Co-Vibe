import { describe, it, expect, vi } from 'vitest';
import { runStagingVerification } from './verify-staging.js';

describe('Staging Acceptance Verification Script (CF-01, CF-02, AUTH-01, AUTH-02, RT-01)', () => {
  it('throws clear error when STAGING_API_URL is omitted', async () => {
    await expect(runStagingVerification({})).rejects.toThrow('STAGING_API_URL is required');
  });

  it('passes CF-01, AUTH-01, AUTH-02, CF-02, and RT-01 against compliant staging endpoints', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/health')) {
        return new Response(JSON.stringify({ service: 'api-worker', status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/v1/projects')) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      if (url.includes('/api/v1/projects/proj-1')) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
      }
      if (url.endsWith('/api/v1/pairing/code')) {
        return new Response(JSON.stringify({ ok: true, code: '654321' }), { status: 200 });
      }
      if (url.endsWith('/api/v1/pairing/verify')) {
        return new Response(JSON.stringify({ ok: true, token: 'rt-jwt-token' }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const createWebSocket = () => {
      const listeners = new Map<string, Array<(ev?: unknown) => void>>();
      setTimeout(() => {
        for (const fn of listeners.get('message') ?? []) {
          fn({ data: new Uint8Array([0, 0]) });
        }
      }, 5);
      return {
        addEventListener: (event: string, listener: (ev?: unknown) => void) => {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
        },
        close: () => {},
      };
    };

    const results = await runStagingVerification(
      {
        stagingApiUrl: 'https://api-staging.co-vibe.dev/',
        stagingToken: 'member-token',
        stagingNonMemberToken: 'outsider-token',
        stagingProjectId: 'proj-1',
        stagingWorkspaceId: 'ws-1',
        runtimeUrl: 'http://127.0.0.1:7890',
      },
      { fetchFn: fetchMock as unknown as typeof fetch, createWebSocket }
    );

    expect(results).toHaveLength(5);
    expect(results.every((r) => r.status === 'passed')).toBe(true);
  });

  it('reports failed status when CF-01, AUTH-01, AUTH-02, CF-02, or RT-01 fail', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/health')) {
        return new Response(JSON.stringify({ status: 'degraded' }), { status: 503 });
      }
      if (url.endsWith('/api/v1/projects')) {
        return new Response('OK', { status: 200 });
      }
      if (url.includes('/api/v1/projects/proj-1')) {
        return new Response('OK', { status: 200 });
      }
      if (url.endsWith('/api/v1/pairing/code')) {
        return new Response(JSON.stringify({ ok: false }), { status: 500 });
      }
      return new Response('Not Found', { status: 404 });
    });

    const createWebSocket = () => {
      const listeners = new Map<string, Array<(ev?: unknown) => void>>();
      setTimeout(() => {
        for (const fn of listeners.get('error') ?? []) {
          fn(new Error('ws refused'));
        }
      }, 5);
      return {
        addEventListener: (event: string, listener: (ev?: unknown) => void) => {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
        },
        close: () => {},
      };
    };

    const results = await runStagingVerification(
      {
        stagingApiUrl: 'https://api-staging.co-vibe.dev',
        stagingToken: 'member-token',
        stagingNonMemberToken: 'outsider-token',
        stagingProjectId: 'proj-1',
        stagingWorkspaceId: 'ws-1',
        runtimeUrl: 'http://127.0.0.1:7890',
      },
      { fetchFn: fetchMock as unknown as typeof fetch, createWebSocket }
    );

    expect(results).toHaveLength(5);
    expect(results.every((r) => r.status === 'failed')).toBe(true);
  });
});
