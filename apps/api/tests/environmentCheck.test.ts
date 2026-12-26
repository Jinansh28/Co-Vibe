import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HealthCheckResponseSchema } from '@co-vibe/protocol';
import app from '../src/index.js';
import { getAgentHistoryService } from '../src/services/agentHistoryService.js';
import { getAuditService } from '../src/services/auditService.js';
import { resetEnvironmentCheck } from '../src/services/environmentCheck.js';
import { getGithubTokenService } from '../src/services/githubTokenService.js';
import { getProjectService } from '../src/services/projectService.js';
import { ServiceUnavailableError } from '../src/services/serviceErrors.js';

const REF = 'abcdefghijklmnopqrst';
const env = (changes: Record<string, string | undefined> = {}) => ({
  ENVIRONMENT: 'staging',
  SUPABASE_URL: `https://${REF}.supabase.co`,
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fixture_0123456789',
  EXPECTED_SUPABASE_REF: REF,
  SUPABASE_JWT_SECRET: 'fixture-user-secret-0123456789',
  RUNTIME_JWT_SECRET: 'fixture-runtime-secret-0123456789',
  ALLOWED_ORIGINS: 'https://web.example.invalid',
  DEPLOY_COMMIT: 'c1',
  ...changes,
});

describe('Worker environment self-check', () => {
  let tables: Record<string, { status: number; code: string }>;
  let requests: string[];
  let network: 'up' | 'down';

  beforeEach(() => {
    resetEnvironmentCheck();
    tables = {};
    requests = [];
    network = 'up';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        requests.push(url.pathname.split('/').pop()! + url.search);
        if (network === 'down') throw new TypeError('fetch failed');
        const failure = tables[url.pathname.split('/').pop()!];
        return Response.json(failure ? { code: failure.code, message: 'fixture' } : [], {
          status: failure?.status ?? 200,
        });
      })
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const health = async (bindings: object) => {
    const response = await app.request('/api/v1/health', {}, bindings as never);
    const body = HealthCheckResponseSchema.parse(await response.json());
    return { http: response.status, body };
  };

  it.each(['staging', 'production'])('is healthy in %s only with the real schema', async (name) => {
    const { http, body } = await health(env({ ENVIRONMENT: name }));
    expect(http).toBe(200);
    expect(body).toMatchObject({
      status: 'ok',
      environment: name,
      commit: 'c1',
      checks: { configuration: 'ok', database: 'ok' },
    });
    expect(requests).toHaveLength(15);
    expect(requests.every((request) => request.includes('limit=0'))).toBe(true);
  });

  it.each([
    ['a missing table', 'github_oauth_tokens', 404, 'PGRST205'],
    ['a missing column', 'projects', 400, '42703'],
    ['a missing grant', 'users', 403, '42501'],
  ])('is down with %s', async (_name, table, status, code) => {
    tables[table] = { status, code };
    const { http, body } = await health(env());
    expect(http).toBe(503);
    expect(body).toMatchObject({ status: 'down', checks: { database: 'failed' } });
    expect(JSON.stringify(body)).not.toContain(table);
  });

  it('separates an unreachable database from a wrong schema, and recovers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      network = 'down';
      expect((await health(env())).body).toMatchObject({
        status: 'degraded',
        checks: { configuration: 'ok', database: 'unavailable' },
      });
      network = 'up';
      vi.setSystemTime(Date.now() + 11_000);
      expect((await health(env())).body.status).toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reuses a finished database check for repeated requests', async () => {
    await health(env());
    await Promise.all([health(env()), health(env()), health(env())]);
    expect(requests).toHaveLength(15);
  });

  it.each([
    ['SUPABASE_URL', { SUPABASE_URL: undefined }],
    ['SUPABASE_SERVICE_ROLE_KEY', { SUPABASE_SERVICE_ROLE_KEY: undefined }],
    ['EXPECTED_SUPABASE_REF', { EXPECTED_SUPABASE_REF: undefined }],
    ['EXPECTED_SUPABASE_REF', { SUPABASE_URL: 'https://zyxwvutsrqponmlkjihg.supabase.co' }],
    ['SUPABASE_JWT_SECRET', { SUPABASE_JWT_SECRET: undefined }],
    ['RUNTIME_JWT_SECRET', { RUNTIME_JWT_SECRET: undefined }],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: undefined }],
    ['ENVIRONMENT', { ENVIRONMENT: 'preview' }],
  ])('refuses every other route when %s is wrong: %j', async (setting, change) => {
    for (const ENVIRONMENT of ['production', 'staging']) {
      const { http, body } = await health(env({ ENVIRONMENT, ...change }));
      expect(http, ENVIRONMENT).toBe(503);
      expect(body).toMatchObject({ status: 'down', checks: { configuration: 'failed' } });
      expect(JSON.stringify(body)).not.toContain(setting);
    }

    if (setting.endsWith('_JWT_SECRET')) return; // Those routes return their own 500.
    for (const path of ['/', '/api/v1/projects', '/ws/runtime', '/api/v1/workspaces/x/room']) {
      for (const ENVIRONMENT of ['production', 'staging']) {
        const response = await app.request(path, {}, env({ ENVIRONMENT, ...change }) as never);
        expect(response.status, `${ENVIRONMENT} ${path}`).toBe(503);
      }
    }
    expect(requests).toEqual([]);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).toContain(setting);
  });

  it('never answers from memory outside development and tests', async () => {
    const unset = { ENVIRONMENT: 'production' } as never;
    for (const create of [
      getProjectService,
      getAgentHistoryService,
      getAuditService,
      getGithubTokenService,
    ]) {
      expect(() => create(unset)).toThrow(ServiceUnavailableError);
      expect(() => create({ ENVIRONMENT: 'development' } as never)).not.toThrow();
    }

    tables.users = { status: 404, code: 'PGRST205' };
    const read = (name: string) =>
      getProjectService(env({ ENVIRONMENT: name }) as never).listUserProjects('fixture');
    await expect(read('staging')).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(read('production')).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(read('development')).resolves.toBeDefined();
  });

  it('says that development was not checked instead of claiming a healthy database', async () => {
    const { http, body } = await health({ ENVIRONMENT: 'development' });
    expect(http).toBe(200);
    expect(body.checks).toEqual({ configuration: 'not_checked', database: 'not_checked' });
    expect(requests).toEqual([]);
  });
});
