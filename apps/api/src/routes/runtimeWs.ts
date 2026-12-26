import { Hono } from 'hono';
import { verify } from 'hono/jwt';
import { RuntimeGrantSchema, type RuntimeGrant } from '@co-vibe/protocol';
import { resolveJwtSecret, type Env } from '../middleware/auth.js';
import { connectRuntime } from '../services/runtimeBridge.js';
import { runtimeGrantHasWriteAccess } from './runtimePairing.js';

export const runtimeWsRoutes = new Hono<Env>();

runtimeWsRoutes.get('/', async (c) => {
  const secretResolution = resolveJwtSecret('runtime', c.env);
  if (!secretResolution.ok) {
    return c.json(
      {
        error: 'Internal Server Error',
        message: 'Server authentication configuration error',
      },
      500
    );
  }

  const authHeader = c.req.header('Authorization');
  let token = c.req.query('token');

  if (!token && authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  }

  if (!token) {
    const secProtocol = c.req.header('Sec-WebSocket-Protocol');
    if (secProtocol) {
      const parts = secProtocol.split(',').map((s) => s.trim());
      const bearerPart = parts.find((p) => p.startsWith('bearer.') || p.startsWith('Bearer.'));
      if (bearerPart) {
        token = bearerPart.substring(7);
      } else if (parts[0] && !parts[0].includes(' ')) {
        token = parts[0];
      }
    }
  }

  if (!token) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'Missing runtime authentication token',
      },
      401
    );
  }

  let payload: RuntimeGrant;
  try {
    payload = RuntimeGrantSchema.parse(await verify(token, secretResolution.secret, 'HS256'));
  } catch (_err) {
    return c.json(
      {
        error: 'Unauthorized',
        message: 'Invalid or expired runtime token',
      },
      401
    );
  }

  try {
    if (!(await runtimeGrantHasWriteAccess(payload, c.env)))
      return c.json({ error: 'Runtime access revoked' }, 403);
  } catch {
    return c.json({ error: 'Runtime authorization unavailable' }, 503);
  }

  if (c.req.header('Upgrade') === 'websocket') {
    // The socket has to outlive this request, so a Durable Object owns it. See ADR-016.
    try {
      return await connectRuntime(c.env, payload);
    } catch (err) {
      console.error('[runtime] Connection was not accepted', {
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json({ error: 'Runtime connection unavailable' }, 503);
    }
  }

  return c.json({
    status: 'connected',
    runtimeId: payload.sub,
    workspaceId: payload.workspaceId,
    message: 'Outbound WebSocket runtime endpoint ready',
  });
});
