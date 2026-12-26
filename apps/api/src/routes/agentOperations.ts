import { Hono, type Context } from 'hono';
import {
  OperationClaimSchema,
  OperationDecisionSchema,
  OperationProposalSchema,
  OperationResultBodySchema,
  type RuntimeGrant,
} from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import { AgentOperations, OperationRefused } from '../services/agentOperations.js';
import { getProjectService } from '../services/projectService.js';
import { refuseOverBudget } from '../services/recordBudget.js';
import { authorizeRuntime } from './runtimePairing.js';

/** For the paired runtime, with its grant. A grant is no session, so it cannot decide. */
export const runtimeOperationRoutes = new Hono<Env>();
/** For the signed-in person. */
export const agentOperationRoutes = new Hono<Env>();

const refused = (c: Context<Env>, { status, code, message, operation }: OperationRefused) =>
  c.json({ error: 'Refused', code, message, ...(operation ? { operation } : {}) }, status);

async function answer(c: Context<Env>, work: () => Promise<object>, status: 200 | 201 = 200) {
  c.header('Cache-Control', 'no-store');
  try {
    return c.json({ operation: await work() }, status);
  } catch (error) {
    if (error instanceof OperationRefused) return refused(c, error);
    throw error;
  }
}

const invalid = (c: Context<Env>) =>
  c.json({ error: 'Bad Request', code: 'INVALID_REQUEST', message: 'Invalid operation.' }, 400);
const idOf = (c: Context<Env>) => (c.req.param('id') ?? '').toLowerCase();
const isId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);

/** `write` asks for the current membership, so removed access ends here too. */
async function withGrant(
  c: Context<Env>,
  access: 'write' | 'own',
  use: (grant: RuntimeGrant) => Promise<Response>
): Promise<Response> {
  const result = await authorizeRuntime(c, access === 'write');
  return result instanceof Response ? result : use(result);
}

runtimeOperationRoutes.post('/', (c) =>
  withGrant(c, 'write', async (grant) => {
    const body = OperationProposalSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return invalid(c);
    const refusal = await refuseOverBudget(c, grant.workspaceId);
    if (refusal) return refusal;
    return answer(c, () => new AgentOperations(c.env).register(grant, body.data), 201);
  })
);

runtimeOperationRoutes.get('/:id', (c) =>
  withGrant(c, 'own', async (grant) => {
    if (!isId(idOf(c))) return invalid(c);
    return answer(c, () => new AgentOperations(c.env).forRuntime(grant, idOf(c)));
  })
);

runtimeOperationRoutes.post('/:id/claim', (c) =>
  withGrant(c, 'write', async (grant) => {
    const body = OperationClaimSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success || !isId(idOf(c))) return invalid(c);
    return answer(c, () => new AgentOperations(c.env).claim(grant, idOf(c), body.data));
  })
);

runtimeOperationRoutes.post('/:id/result', (c) =>
  withGrant(c, 'own', async (grant) => {
    const body = OperationResultBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success || !isId(idOf(c))) return invalid(c);
    return answer(c, () => new AgentOperations(c.env).finish(grant, idOf(c), body.data));
  })
);

/** Returns the service after the current membership allowed the decision. */
async function forEditor(c: Context<Env>): Promise<AgentOperations | Response> {
  const missing = () =>
    c.json({ error: 'Not Found', code: 'OPERATION_NOT_FOUND', message: 'Not found.' }, 404);
  if (!isId(idOf(c))) return missing();
  const operations = new AgentOperations(c.env);
  const workspaceId = await operations.workspaceOf(idOf(c));
  if (!workspaceId) return missing();
  const membership = await getProjectService(c.env).checkWorkspaceMembership(
    workspaceId,
    c.get('authUser').sub
  );
  // The same answer as for an unknown ID, so it does not tell which IDs exist.
  if (membership.status !== 'ok') return missing();
  if (!['owner', 'editor'].includes(membership.role))
    return c.json(
      { error: 'Forbidden', code: 'NO_WRITE_ACCESS', message: 'Viewers cannot decide about this.' },
      403
    );
  return operations;
}

for (const [path, decision] of [
  ['approve', 'approved'],
  ['reject', 'rejected'],
] as const)
  agentOperationRoutes.post(`/agent/operations/:id/${path}`, async (c) => {
    const operations = await forEditor(c);
    if (operations instanceof Response) return operations;
    const body = OperationDecisionSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return invalid(c);
    return answer(c, () =>
      operations.decide(c.get('authUser').sub, idOf(c), body.data.digest, decision)
    );
  });
