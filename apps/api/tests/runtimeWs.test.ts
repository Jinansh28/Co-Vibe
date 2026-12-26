import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { sign } from 'hono/jwt';
import app from '../src/index.js';
import { RUNTIME_GRANT_HEADER } from '../src/durable-objects/RuntimeConnection.js';
import { inMemoryProjectService, SupabaseProjectService } from '../src/services/projectService.js';

import { DEV_RUNTIME_JWT_SECRET as SECRET } from '../src/middleware/auth.js';

const OWNER = 'fixture-account';
const DATABASE = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
  EXPECTED_SUPABASE_REF: 'fixture',
  ALLOWED_ORIGINS: 'https://web.example.invalid',
};

function runtimeClaims(overrides: Record<string, unknown> = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: 'co-vibe-worker',
    aud: 'co-vibe-runtime-bridge',
    sub: 'rt-test',
    userId: OWNER,
    role: 'runtime',
    workspaceId: 'ws-test',
    iat,
    exp: iat + 3600,
    ...overrides,
  };
}

describe('Worker Runtime WebSocket Route (/ws/runtime)', () => {
  beforeEach(() => {
    vi.spyOn(inMemoryProjectService, 'checkWorkspaceMembership').mockImplementation(
      async (workspaceId) => ({
        status: 'ok',
        role: 'owner',
        projectId: 'fixture-project',
        workspaceId,
      })
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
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
    const payload = runtimeClaims({
      sub: 'runtime-node-01',
      role: 'runtime',
      workspaceId: 'ws-789',
    });
    const token = await sign(payload, SECRET, 'HS256');

    const res = await app.request(`/ws/runtime?token=${token}`);
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, any>;
    expect(body.status).toBe('connected');
    expect(body.runtimeId).toBe('runtime-node-01');
    expect(body.workspaceId).toBe('ws-789');
  });

  it('accepts valid runtime token passed via Authorization Bearer header', async () => {
    const payload = runtimeClaims({
      sub: 'runtime-node-02',
      role: 'runtime',
      workspaceId: 'ws-101',
    });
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
    const payload = runtimeClaims({
      sub: 'runtime-node-03',
      role: 'runtime',
    });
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
      ...DATABASE,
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
      ...DATABASE,
      ENVIRONMENT: 'production',
      RUNTIME_JWT_SECRET: SECRET,
    } as any);
    expect(res.status).toBe(500);
  });

  it('accepts valid token signed with RUNTIME_JWT_SECRET in production', async () => {
    vi.spyOn(SupabaseProjectService.prototype, 'checkWorkspaceMembership').mockResolvedValue({
      status: 'ok',
      role: 'owner',
      projectId: 'fixture-project',
      workspaceId: 'ws-prod',
    });
    const runtimeSecret = 'prod-runtime-secret-xyz';
    const token = await sign(
      runtimeClaims({ sub: 'runtime-prod-01', workspaceId: 'ws-prod' }),
      runtimeSecret,
      'HS256'
    );
    const res = await app.request(`/ws/runtime?token=${token}`, {}, {
      ...DATABASE,
      ENVIRONMENT: 'production',
      RUNTIME_JWT_SECRET: runtimeSecret,
    } as any);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.runtimeId).toBe('runtime-prod-01');
  });

  it('does not accept a user JWT or a signed grant with incomplete runtime claims', async () => {
    const iat = Math.floor(Date.now() / 1000);
    const invalidClaims = [
      { workspaceId: undefined },
      { workspaceId: '../outside' },
      { role: 'authenticated' },
      { iss: 'supabase' },
      { aud: 'co-vibe-loopback' },
      { sub: '' },
      { userId: undefined },
      { iat: undefined },
      { iat: iat + 60 },
      { exp: undefined },
      { exp: iat },
      { exp: iat + 172_800 },
    ];
    for (const overrides of invalidClaims) {
      const token = await sign(runtimeClaims(overrides), SECRET, 'HS256');
      expect((await app.request(`/ws/runtime?token=${token}`)).status).toBe(401);
    }
    const userSecret = 'test-user-signing-secret';
    const userToken = await sign(runtimeClaims(), userSecret, 'HS256');
    expect(
      (
        await app.request(
          `/ws/runtime?token=${userToken}`,
          {},
          {
            SUPABASE_JWT_SECRET: userSecret,
          }
        )
      ).status
    ).toBe(401);
    expect(
      (
        await app.request(
          `/ws/runtime?token=${userToken}`,
          {},
          {
            ...DATABASE,
            ENVIRONMENT: 'production',
            SUPABASE_JWT_SECRET: userSecret,
          }
        )
      ).status
    ).toBe(500);
  });

  it('hands an upgrade to the object of the user and workspace in the grant, without the token', async () => {
    const names: string[] = [];
    const requests: Request[] = [];
    let answer: () => Response = () => new Response('owner');
    const env = {
      WORKSPACE_ROOM: {
        idFromName: (name: string) => name,
        get: (name: string) => ({
          fetch: async (request: Request) => {
            names.push(name);
            requests.push(request);
            return answer();
          },
        }),
      },
    } as any;
    const upgrade = async (secret = SECRET, claims = {}) => {
      const token = await sign(runtimeClaims(claims), secret, 'HS256');
      const headers = { Upgrade: 'websocket', [RUNTIME_GRANT_HEADER]: '{"userId":"forged"}' };
      return { token, response: await app.request(`/ws/runtime?token=${token}`, { headers }, env) };
    };

    const { token, response } = await upgrade();
    expect(await response.text()).toBe('owner');
    expect(names).toEqual([`runtime:ws-test:${OWNER}`]);
    expect(JSON.parse(requests[0].headers.get(RUNTIME_GRANT_HEADER)!)).toMatchObject({
      userId: OWNER,
      workspaceId: 'ws-test',
    });
    expect(requests[0].url + JSON.stringify([...requests[0].headers])).not.toContain(token);

    // A refused runtime never reaches an object.
    expect((await upgrade('another-secret')).response.status).toBe(401);
    expect((await upgrade(SECRET, { exp: 1 })).response.status).toBe(401);
    vi.mocked(inMemoryProjectService.checkWorkspaceMembership).mockResolvedValueOnce({
      status: 'forbidden',
    });
    expect((await upgrade()).response.status).toBe(403);
    expect(names).toHaveLength(1);

    // The runtime retries after a 503.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    answer = () => {
      throw new Error('Durable Object reset');
    };
    const failed = (await upgrade()).response;
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain('Durable Object');
  });
});
