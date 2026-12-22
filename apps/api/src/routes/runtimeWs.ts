import { Hono } from 'hono';
import { verify } from 'hono/jwt';
import { RuntimeGrantSchema, type RuntimeGrant } from '@co-vibe/protocol';
import { resolveJwtSecret, type Env } from '../middleware/auth.js';
import { runtimeBridge } from '../services/runtimeBridge.js';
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

  const isWsUpgrade = c.req.header('Upgrade') === 'websocket';

  if (isWsUpgrade && typeof WebSocketPair !== 'undefined') {
    const [client, server] = Object.values(new WebSocketPair());

    server.accept();

    const cleanup = runtimeBridge.registerConnection({
      runtimeId: payload.sub,
      workspaceId: payload.workspaceId,
      userId: payload.userId,
      expiresAt: payload.exp * 1000,
      socket: server,
    });

    server.addEventListener('message', async (event) => {
      try {
        if (Date.now() >= payload.exp * 1000) {
          cleanup();
          server.close(1008, 'Runtime pairing expired');
          return;
        }
        const rawData =
          typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
        const msg: { type?: unknown; id?: unknown } | null = JSON.parse(rawData);

        if (msg?.type === 'ping') {
          let allowed: boolean;
          try {
            allowed = await runtimeGrantHasWriteAccess(payload, c.env);
          } catch {
            // Fail closed, but let the daemon reconnect. It treats 1008 as a permanent denial.
            cleanup();
            server.close(1013, 'Runtime authorization unavailable');
            return;
          }
          if (!allowed) {
            cleanup();
            server.close(1008, 'Runtime access revoked');
            return;
          }
          server.send(
            JSON.stringify({
              type: 'pong',
              timestamp: Date.now(),
              replyTo: msg.id,
            })
          );
          return;
        }

        runtimeBridge.handleIncomingMessage(server, msg);
      } catch (_err) {
        // Non-JSON or invalid payload
      }
    });

    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }

  return c.json({
    status: 'connected',
    runtimeId: payload.sub,
    workspaceId: payload.workspaceId,
    message: 'Outbound WebSocket runtime endpoint ready',
  });
});
