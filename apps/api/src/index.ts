import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import type { HealthCheckResponse } from '@co-vibe/protocol';
import { authMiddleware, type Env } from './middleware/auth.js';
import { auditMiddleware } from './middleware/audit.js';
import { authRoutes } from './routes/auth.js';
import { projectRoutes } from './routes/projects.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { runtimeWsRoutes } from './routes/runtimeWs.js';
import { runtimePairingRoutes, runtimePairingExchangeRoutes } from './routes/runtimePairing.js';
import { workspaceWsRoutes } from './routes/workspaceWs.js';
import { gitRoutes } from './routes/git.js';
import { changesetRoutes } from './routes/changesets.js';
import { agentHistoryRoutes } from './routes/agentHistory.js';
import { ServiceUnavailableError } from './services/serviceErrors.js';

export { WorkspaceRoom } from './durable-objects/WorkspaceRoom.js';

const app = new Hono<Env>();

app.onError((err, c) => {
  if (err instanceof ServiceUnavailableError) {
    c.header('Cache-Control', 'no-store');
    return c.json(
      { error: 'Service Unavailable', message: 'A required service is temporarily unavailable' },
      503
    );
  }
  if (err instanceof HTTPException) {
    const res = err.getResponse();
    return c.newResponse(res.body, res);
  }
  console.error('[api] Unhandled error', err);
  return c.text('Internal Server Error', 500);
});

const DEFAULT_DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

export function getWorkerAllowedOrigins(env?: Env['Bindings']): string[] {
  const raw =
    env?.ALLOWED_ORIGINS ||
    (typeof process !== 'undefined' ? process.env?.ALLOWED_ORIGINS : undefined);
  const configured = raw
    ? raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const frontendUrl =
    env?.FRONTEND_URL?.trim() ||
    (typeof process !== 'undefined' ? process.env?.FRONTEND_URL?.trim() : undefined);
  if (frontendUrl && !configured.includes(frontendUrl)) {
    configured.push(frontendUrl);
  }

  if (configured.length > 0) {
    return configured;
  }

  const environment =
    env?.ENVIRONMENT ||
    (typeof process !== 'undefined'
      ? process.env?.ENVIRONMENT || process.env?.NODE_ENV
      : undefined);
  return environment === 'production' ? [] : [...DEFAULT_DEV_ORIGINS];
}

app.use('*', async (c, next) => {
  const allowed = getWorkerAllowedOrigins(c.env);
  const corsMiddleware = cors({
    origin: (origin) => (allowed.includes(origin) ? origin : undefined),
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-Workspace-Id'],
  });
  return corsMiddleware(c, next);
});

const handleHealthCheck = (c: Context<Env>) => {
  const health: HealthCheckResponse = {
    service: 'api-worker',
    status: 'ok',
    timestamp: Date.now(),
    version: '0.1.0',
  };
  return c.json(health);
};

app.get('/health', handleHealthCheck);
app.get('/api/v1/health', handleHealthCheck);

app.get('/', (c) => {
  return c.json({ name: 'Co-Vibe API Worker', status: 'online' });
});

// Runtime WebSocket — unauthenticated at app level (uses its own token auth)
app.route('/ws/runtime', runtimeWsRoutes);
app.route('/api/v1/runtime/pairing', runtimePairingExchangeRoutes);

// Workspace WebSocket — mounted at app level to bypass authMiddleware.
// The route handler performs its own token introspection via Supabase.
// Browser WebSocket APIs cannot send Authorization headers, so the token
// is passed as a query parameter and verified server-side.
app.route('/api/v1/workspaces', workspaceWsRoutes);

// All other API v1 routes — guarded by JWT authMiddleware + audit logging
const apiV1 = new Hono<Env>();
apiV1.route('/ws/runtime', runtimeWsRoutes);
apiV1.use('*', authMiddleware);
apiV1.use('*', auditMiddleware);
apiV1.route('/auth', authRoutes);
apiV1.route('/projects', projectRoutes);
apiV1.route('/projects', workspaceRoutes);
apiV1.route('/workspaces', runtimePairingRoutes);
apiV1.route('/workspaces', gitRoutes);
apiV1.route('/changesets', changesetRoutes);
apiV1.route('/', agentHistoryRoutes);

app.route('/api/v1', apiV1);

export default app;
