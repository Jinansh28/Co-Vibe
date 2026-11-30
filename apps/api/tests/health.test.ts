import { describe, it, expect } from 'vitest';
import app from '../src/index.js';

describe('API Worker Health & Unauthenticated Check (CF-01, AUTH-01)', () => {
  it('GET /api/v1/health returns 200 OK without authentication', async () => {
    const res = await app.request('/api/v1/health');
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.service).toBe('api-worker');
    expect(body.status).toBe('ok');
    expect(body.version).toBe('0.1.0');
    expect(typeof body.timestamp).toBe('number');
  });

  it('GET /health returns 200 OK without authentication', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.service).toBe('api-worker');
    expect(body.status).toBe('ok');
  });

  it('GET /api/v1/projects without token still returns 401 Unauthorized (AUTH-01)', async () => {
    const res = await app.request('/api/v1/projects');
    expect(res.status).toBe(401);
  });
});
