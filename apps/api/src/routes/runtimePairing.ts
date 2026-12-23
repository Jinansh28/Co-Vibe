import { Hono, type Context } from 'hono';
import { sign, verify } from 'hono/jwt';
import {
  canonicalWorkspaceId,
  normalizeWorkspaceId,
  PairingRedeemSchema,
  RUNTIME_GRANT_TTL_SECONDS,
  RUNTIME_PROTOCOL_HEADER,
  RUNTIME_PROTOCOL_VERSION,
  RuntimeIdentitySchema,
  RuntimeGrantSchema,
  type RuntimeGrant,
} from '@co-vibe/protocol';
import { resolveJwtSecret, type Env } from '../middleware/auth.js';
import { getProjectService } from '../services/projectService.js';

export const runtimePairingRoutes = new Hono<Env>();
export const runtimePairingExchangeRoutes = new Hono<Env>();

const PAIRING_EXPIRY_MS = 5 * 60 * 1000;

export interface StoredPairing {
  workspaceId: string;
  userId: string;
  runtimeId: string;
  publicKey: string;
  code: string;
  expiresAt: number;
}

function pairingStore(namespace: DurableObjectNamespace, workspaceId: string) {
  return namespace.get(namespace.idFromName(workspaceId));
}

runtimePairingRoutes.post('/:workspaceId/runtime/pairing', async (c) => {
  const workspaceId = normalizeWorkspaceId(c.req.param('workspaceId'));
  const userId = c.get('authUser').sub;
  if (typeof userId !== 'string' || !userId) return c.json({ error: 'Unauthorized' }, 401);

  const identity = RuntimeIdentitySchema.safeParse(await c.req.json().catch(() => null));
  if (!identity.success) return c.json({ error: 'Invalid runtime identity' }, 400);

  const membership = await getProjectService(c.env).checkWorkspaceMembership(workspaceId, userId);
  if (membership.status === 'invalid_id') return c.json({ error: 'Invalid workspace ID' }, 400);
  if (membership.status === 'not_found') return c.json({ error: 'Workspace not found' }, 404);
  if (membership.status !== 'ok' || !['owner', 'editor'].includes(membership.role)) {
    return c.json({ error: 'Runtime pairing requires workspace write access' }, 403);
  }

  const room = c.env?.WORKSPACE_ROOM;
  if (!room || !resolveJwtSecret('runtime', c.env).ok) {
    return c.json({ error: 'Runtime pairing unavailable' }, 500);
  }

  const challengeId = crypto.randomUUID();
  const code = (crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000)
    .toString()
    .padStart(6, '0');
  const expiresAt = Date.now() + PAIRING_EXPIRY_MS;
  const pairing: StoredPairing = { ...identity.data, workspaceId, userId, code, expiresAt };
  const stored = await pairingStore(room, workspaceId).fetch(
    new Request(`https://room/internal/runtime-pairing/${challengeId}`, {
      method: 'PUT',
      body: JSON.stringify(pairing),
    })
  );
  if (!stored.ok) return c.json({ error: 'Runtime pairing unavailable' }, 503);

  c.header('Cache-Control', 'no-store');
  return c.json({ challengeId, workspaceId, code, expiresAt });
});

runtimePairingExchangeRoutes.post('/exchange', async (c) => {
  if (isOutdated(c)) return c.json(OUTDATED, 426);
  const input = PairingRedeemSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: 'Invalid pairing request' }, 400);
  const { workspaceId, challengeId } = input.data;
  if (!canonicalWorkspaceId(workspaceId)) return c.json({ error: 'Invalid workspace ID' }, 400);
  const room = c.env?.WORKSPACE_ROOM;
  const secret = resolveJwtSecret('runtime', c.env);
  if (!room || !secret.ok) return c.json({ error: 'Runtime pairing unavailable' }, 500);

  const result = await pairingStore(room, workspaceId).fetch(
    new Request(`https://room/internal/runtime-pairing/${challengeId}`, {
      method: 'POST',
      body: JSON.stringify(input.data),
    })
  );
  if (!result.ok) return c.json({ error: 'Invalid, expired or used pairing code' }, 401);
  const { runtimeId, userId } = await result.json<StoredPairing>();

  const membership = await getProjectService(c.env).checkWorkspaceMembership(workspaceId, userId);
  if (membership.status !== 'ok' || !['owner', 'editor'].includes(membership.role)) {
    return c.json({ error: 'Runtime pairing requires workspace write access' }, 403);
  }

  const iat = Math.floor(Date.now() / 1000);
  const grant: RuntimeGrant = {
    iss: 'co-vibe-worker',
    aud: 'co-vibe-runtime-bridge',
    sub: runtimeId,
    userId,
    role: 'runtime',
    workspaceId,
    iat,
    exp: iat + RUNTIME_GRANT_TTL_SECONDS,
  };
  c.header('Cache-Control', 'no-store');
  return c.json({ token: await sign(grant, secret.secret, 'HS256'), grant });
});

/**
 * Recheck an issued grant against current membership before local protected access.
 * Throws when membership cannot be read, so an outage is never treated as a revocation.
 */
export async function runtimeGrantHasWriteAccess(
  grant: Pick<RuntimeGrant, 'workspaceId' | 'userId'>,
  env: Env['Bindings']
) {
  const membership = await getProjectService(env).checkWorkspaceMembership(
    grant.workspaceId,
    grant.userId
  );
  return membership.status === 'ok' && ['owner', 'editor'].includes(membership.role);
}

const isOutdated = (c: Context<Env>) =>
  !(Number(c.req.header(RUNTIME_PROTOCOL_HEADER)) >= RUNTIME_PROTOCOL_VERSION);
const OUTDATED = {
  error: 'Runtime outdated',
  code: 'RUNTIME_OUTDATED',
  message: 'Update the runtime. This version runs commands of the agent without asking.',
};

/** Returns the verified grant of a paired runtime. `write` also needs the current membership. */
export async function authorizeRuntime(
  c: Context<Env>,
  write: boolean
): Promise<RuntimeGrant | Response> {
  c.header('Cache-Control', 'no-store');
  const secret = resolveJwtSecret('runtime', c.env);
  if (!secret.ok) return c.json({ error: 'Runtime authorization unavailable' }, 503);
  const token = c.req.header('Authorization')?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) return c.json({ error: 'Missing runtime grant' }, 401);
  let grant: RuntimeGrant;
  try {
    grant = RuntimeGrantSchema.parse(await verify(token, secret.secret, 'HS256'));
  } catch {
    return c.json({ error: 'Invalid or expired runtime grant' }, 401);
  }
  if (isOutdated(c)) return c.json(OUTDATED, 403);
  if (!write) return grant;
  try {
    if (!(await runtimeGrantHasWriteAccess(grant, c.env)))
      return c.json({ error: 'Runtime access revoked' }, 403);
    return grant;
  } catch {
    return c.json({ error: 'Runtime authorization unavailable' }, 503);
  }
}

runtimePairingExchangeRoutes.post('/validate', async (c) => {
  const grant = await authorizeRuntime(c, true);
  return grant instanceof Response ? grant : c.body(null, 204);
});
