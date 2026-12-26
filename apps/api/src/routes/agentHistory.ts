import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { limitedList, normalizeWorkspaceId } from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import {
  AGENT_TASK_STATUSES,
  getAgentHistoryService,
  isCancelling,
  startedByAnother,
  type AgentTaskDetails,
} from '../services/agentHistoryService.js';
import { cancelAgentRun, reconcileTask } from '../services/agentRecovery.js';
import { closeOperations, savedOperations } from '../services/agentOperations.js';
import { getProjectService } from '../services/projectService.js';
import { refuseOverBudget } from '../services/recordBudget.js';
import { WriteError } from '../services/serviceErrors.js';

export const agentHistoryRoutes = new Hono<Env>();

/** `store` also counts what the request adds to the database. */
type Access = boolean | 'store';

async function authorizeWorkspaceAccess(
  c: Context<Env>,
  workspaceId: string,
  requireWrite: Access
): Promise<Response | null> {
  const authUser = c.get('authUser');
  if (!authUser?.sub) {
    return c.json({ error: 'Unauthorized', message: 'Missing user identity' }, 401);
  }

  const membership = await getProjectService(c.env).checkWorkspaceMembership(
    workspaceId,
    authUser.sub
  );

  if (membership.status === 'invalid_id') {
    return c.json({ error: 'Bad Request', message: 'Invalid workspace UUID format' }, 400);
  }

  if (membership.status === 'not_found') {
    return c.json({ error: 'Not Found', message: 'Workspace not found' }, 404);
  }

  if (membership.status === 'forbidden') {
    return c.json(
      { error: 'Forbidden', message: 'User is not a member of this workspace project' },
      403
    );
  }

  if (requireWrite && membership.role === 'viewer') {
    return c.json({ error: 'Forbidden', message: 'Viewer role cannot modify agent tasks' }, 403);
  }

  return requireWrite === 'store' ? refuseOverBudget(c, workspaceId) : null;
}

async function authorizeTaskAccess(
  c: Context<Env>,
  taskId: string,
  requireWrite: Access
): Promise<Response | null> {
  const service = getAgentHistoryService(c.env);
  const workspaceId = await service.getTaskWorkspaceId(taskId);
  if (!workspaceId) {
    return c.json({ error: 'Not Found', message: 'Agent task not found' }, 404);
  }
  return authorizeWorkspaceAccess(c, workspaceId, requireWrite);
}

/**
 * A run uses the computer of the person who started it, so only this person reports about it. The
 * other editors can read it. Without a run ID this is about the newest run, and the answer names
 * it, so a run that starts in the meantime is not changed instead.
 */
async function authorizeRunReport(
  c: Context<Env>,
  taskId: string,
  runId?: string,
  access: Access = 'store'
): Promise<{ failure: Response } | { runId?: string }> {
  const authError = await authorizeTaskAccess(c, taskId, access);
  if (authError) return { failure: authError };
  const { runs } = await getAgentHistoryService(c.env).getTaskState(taskId);
  // The service refuses a run that does not belong to the task.
  const run = runId ? runs.find(({ id }) => id === runId) : runs[0];
  if (run && startedByAnother(run, c.get('authUser').sub)) return { failure: notYourRun(c) };
  return { runId: runId ?? run?.id };
}

const notYourRun = (c: Context<Env>) =>
  c.json(
    {
      error: 'Forbidden',
      code: 'NOT_YOUR_RUN',
      message: 'Only the person who started this run can report about it.',
    },
    403
  );

/** IDs from the caller make a repeated request safe. The database returns them in lowercase. */
const IdSchema = z.guid().toLowerCase();

const CreateAgentTaskSchema = z
  .object({
    prompt: z.string().trim().min(1, 'Prompt cannot be empty'),
    taskId: IdSchema.optional(),
    runId: IdSchema.optional(),
  })
  .refine((body) => Boolean(body.taskId) === Boolean(body.runId), {
    message: 'taskId and runId must be sent together',
  });

const AddConversationSchema = z
  .object({
    id: IdSchema.optional(),
    /** Starts this run of the task, for a further message in a conversation. */
    runId: IdSchema.optional(),
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.string().min(1, 'Content cannot be empty'),
    tool_calls: z.any().optional(),
  })
  .refine((body) => body.id || !body.runId, { message: 'runId needs a message id' });

const DiffDataSchema = z
  .object({ changeSetId: z.string().min(1).optional(), filePath: z.string().optional() })
  .passthrough();

const ProgressEventSchema = z.object({
  state: z.string().optional(),
  stepName: z.string().optional(),
  message: z.string().optional(),
  diffData: DiffDataSchema.optional(),
  toolCallId: IdSchema.optional(),
});

const TaskProgressSchema = z.object({ runId: z.string().min(1).toLowerCase() });

const RunChangeSetSchema = z.object({
  patch: z.string().optional(),
  diffData: DiffDataSchema.optional(),
  changedFiles: limitedList(z.string()).optional(),
  changeSetId: z.string().min(1).optional(),
});

const SaveChangeSetSchema = z.object({
  changeSetId: IdSchema.optional(),
  runId: z.string().min(1).toLowerCase(),
  patch: z.string(),
  changedFiles: limitedList(z.string()).default([]),
});

const UpdateTaskStatusSchema = z.object({
  // Only a runtime can confirm that a run has stopped.
  status: z.enum(AGENT_TASK_STATUSES).refine((status) => status !== 'cancelled', {
    message: 'Use the cancel route to stop a run',
  }),
  error: z.string().optional(),
  runId: IdSchema.optional(),
});

/** The task or run in the address. */
const idParam = (c: Context<Env>, name: string) => (c.req.param(name) ?? '').toLowerCase();

const badRequest = (c: Context<Env>, message: string) =>
  c.json({ error: 'Bad Request', message }, 400);

async function readJson(c: Context<Env>): Promise<{ body: unknown } | { failure: Response }> {
  try {
    return { body: await c.req.json() };
  } catch {
    return { failure: badRequest(c, 'Invalid JSON payload') };
  }
}

const problem = (error: z.ZodError) => error.issues[0]?.message || 'Validation failed';

// GET /api/v1/workspaces/:wsId/agent/tasks
agentHistoryRoutes.get('/workspaces/:wsId/agent/tasks', async (c) => {
  const wsId = normalizeWorkspaceId(c.req.param('wsId'));
  const authError = await authorizeWorkspaceAccess(c, wsId, false);
  if (authError) return authError;

  const service = getAgentHistoryService(c.env);
  const tasks = await service.listWorkspaceTasks(wsId);
  return c.json({ tasks });
});

// POST /api/v1/workspaces/:wsId/agent/tasks
agentHistoryRoutes.post('/workspaces/:wsId/agent/tasks', async (c) => {
  const wsId = normalizeWorkspaceId(c.req.param('wsId'));
  const authError = await authorizeWorkspaceAccess(c, wsId, 'store');
  if (authError) return authError;

  const json = await readJson(c);
  if ('failure' in json) return json.failure;
  const parsed = CreateAgentTaskSchema.safeParse(json.body);
  if (!parsed.success) return badRequest(c, problem(parsed.error));

  const { prompt, taskId, runId } = parsed.data;
  const startedBy = c.get('authUser').sub;
  const ids = { taskId, runId, startedBy };
  const result = await getAgentHistoryService(c.env).createTask(wsId, prompt, ids);
  return c.json(result, 201);
});

/** Members see whether a run or decision is their own, but not the user IDs of others. */
function forUser(task: AgentTaskDetails, userId: string) {
  const change = <T extends { decidedBy?: string }>({ decidedBy, ...saved }: T) => ({
    ...saved,
    decidedByYou: decidedBy === userId,
  });
  return {
    ...task,
    runs: task.runs.map(({ startedBy, ...run }) => ({
      ...run,
      startedByYou: startedBy === userId,
    })),
    changeSet: task.changeSet && change(task.changeSet),
    changeSets: task.changeSets.map(change),
  };
}

// GET /api/v1/agent/tasks/:taskId
agentHistoryRoutes.get('/agent/tasks/:taskId', async (c) => {
  const taskId = idParam(c, 'taskId');
  const authError = await authorizeTaskAccess(c, taskId, false);
  if (authError) return authError;

  const service = getAgentHistoryService(c.env);
  const task = await service.getTaskDetails(taskId);

  if (!task) {
    return c.json({ error: 'Not Found', message: 'Agent task not found' }, 404);
  }

  return c.json({ task: forUser(task, c.get('authUser').sub) });
});

// GET /api/v1/agent/tasks/:taskId/operations
agentHistoryRoutes.get('/agent/tasks/:taskId/operations', async (c) => {
  const taskId = idParam(c, 'taskId');
  const authError = await authorizeTaskAccess(c, taskId, false);
  if (authError) return authError;
  c.header('Cache-Control', 'no-store');
  const operations = await savedOperations(c.env)?.listForTask(taskId, c.get('authUser').sub);
  return c.json({ operations: operations ?? [] });
});

// POST /api/v1/agent/tasks/:taskId/conversations
agentHistoryRoutes.post('/agent/tasks/:taskId/conversations', async (c) => {
  const taskId = idParam(c, 'taskId');
  const authError = await authorizeTaskAccess(c, taskId, 'store');
  if (authError) return authError;

  const json = await readJson(c);
  if ('failure' in json) return json.failure;
  const parsed = AddConversationSchema.safeParse(json.body);
  if (!parsed.success) return badRequest(c, problem(parsed.error));

  const { id, runId, role, content, tool_calls } = parsed.data;
  const service = getAgentHistoryService(c.env);
  const userId = c.get('authUser').sub;
  const { runs } = await service.getTaskState(taskId);
  // The result of a run is saved under the ID of the run.
  if (runs.some((run) => [id, runId].includes(run.id) && startedByAnother(run, userId)))
    return notYourRun(c);
  const active = runs.some(
    (run) => !run.completedAt && !isCancelling(run) && startedByAnother(run, userId)
  );
  if (runId && active)
    return c.json(
      {
        error: 'Conflict',
        code: 'RUN_IN_PROGRESS',
        message:
          'Another member has an unfinished run in this conversation. ' +
          'Wait until it has ended, or start a new conversation.',
      },
      409
    );
  await service.addConversation(taskId, role, content, tool_calls, id);
  if (runId) {
    await service.startRun(taskId, runId, userId).catch((err) => {
      if (!(err instanceof WriteError) || err.outcome === 'conflict') throw err;
      throw new WriteError(
        'partial',
        'The message was saved, but the start of its run was not confirmed. You can try again.'
      );
    });
  }
  return c.json({ ok: true }, 201);
});

async function saveEvent(c: Context<Env>, taskId: string, runId: string, event: unknown) {
  const parsed = ProgressEventSchema.safeParse(event);
  if (!parsed.success) return badRequest(c, problem(parsed.error));
  await getAgentHistoryService(c.env).recordProgressEvent(taskId, runId, parsed.data);
  if (['SUCCESS', 'FAILED', 'CANCELLED'].includes(parsed.data.state ?? ''))
    await closeOperations(c.env, runId);
  return c.json({ ok: true });
}

const eventOf = (body: unknown) => (body as { event?: unknown } | null)?.event ?? body;

// POST /api/v1/agent/tasks/:taskId/runs/:runId/progress
agentHistoryRoutes.post('/agent/tasks/:taskId/runs/:runId/progress', async (c) => {
  const taskId = idParam(c, 'taskId');
  const runId = idParam(c, 'runId');
  const access = await authorizeRunReport(c, taskId, runId);
  if ('failure' in access) return access.failure;

  const json = await readJson(c);
  if ('failure' in json) return json.failure;
  return saveEvent(c, taskId, runId, eventOf(json.body));
});

// POST /api/v1/agent/tasks/:taskId/runs/:runId/changeset
agentHistoryRoutes.post('/agent/tasks/:taskId/runs/:runId/changeset', async (c) => {
  const taskId = idParam(c, 'taskId');
  const runId = idParam(c, 'runId');
  const access = await authorizeRunReport(c, taskId, runId);
  if ('failure' in access) return access.failure;

  const json = await readJson(c);
  if ('failure' in json) return json.failure;
  const parsed = RunChangeSetSchema.safeParse(json.body);
  if (!parsed.success) return badRequest(c, problem(parsed.error));

  const { patch, diffData, changedFiles, changeSetId: id } = parsed.data;
  const changeSetId = await getAgentHistoryService(c.env).saveChangeSet(
    taskId,
    runId,
    patch || (diffData ? JSON.stringify(diffData) : ''),
    changedFiles ?? (diffData?.filePath ? [diffData.filePath] : []),
    id
  );
  return c.json({ changeSetId }, 201);
});

// POST /api/v1/agent/tasks/:taskId/progress
agentHistoryRoutes.post('/agent/tasks/:taskId/progress', async (c) => {
  const taskId = idParam(c, 'taskId');
  const authError = await authorizeTaskAccess(c, taskId, true);
  if (authError) return authError;

  const json = await readJson(c);
  if ('failure' in json) return json.failure;
  const run = TaskProgressSchema.safeParse(json.body);
  if (!run.success) return badRequest(c, 'runId is required');
  const access = await authorizeRunReport(c, taskId, run.data.runId);
  if ('failure' in access) return access.failure;
  return saveEvent(c, taskId, run.data.runId, eventOf(json.body));
});

// POST /api/v1/agent/tasks/:taskId/changesets
agentHistoryRoutes.post('/agent/tasks/:taskId/changesets', async (c) => {
  const taskId = idParam(c, 'taskId');
  const authError = await authorizeTaskAccess(c, taskId, true);
  if (authError) return authError;

  const json = await readJson(c);
  if ('failure' in json) return json.failure;
  const parsed = SaveChangeSetSchema.safeParse(json.body);
  if (!parsed.success) return badRequest(c, problem(parsed.error));

  const { runId, patch, changedFiles, changeSetId: id } = parsed.data;
  const access = await authorizeRunReport(c, taskId, runId);
  if ('failure' in access) return access.failure;
  const changeSetId = await getAgentHistoryService(c.env).saveChangeSet(
    taskId,
    runId,
    patch,
    changedFiles,
    id
  );
  return c.json({ changeSetId }, 201);
});

async function recoveryContext(c: Context<Env>, taskId: string) {
  const history = getAgentHistoryService(c.env);
  const workspaceId = await history.getTaskWorkspaceId(taskId);
  if (!workspaceId) throw new WriteError('conflict', 'The agent task no longer exists.');
  return { env: c.env, history, workspaceId, taskId, userId: c.get('authUser').sub };
}

// POST /api/v1/agent/tasks/:taskId/runs/:runId/cancel
// 200: the run has ended, and `status` says how. 202: the request is saved but not confirmed.
agentHistoryRoutes.post('/agent/tasks/:taskId/runs/:runId/cancel', async (c) => {
  const taskId = idParam(c, 'taskId');
  const authError = await authorizeTaskAccess(c, taskId, true);
  if (authError) return authError;

  const runId = idParam(c, 'runId');
  const answer = await cancelAgentRun(await recoveryContext(c, taskId), runId);
  if (answer === 'unknown_run')
    return c.json({ error: 'Not Found', message: 'Agent run not found' }, 404);
  if (answer === 'not_yours')
    return c.json(
      {
        error: 'Forbidden',
        code: 'NOT_YOUR_RUN',
        message:
          'Only the person who started this run can cancel it, because it uses their computer.',
      },
      403
    );
  return c.json({ ok: true, runId, ...answer }, answer.status === 'cancelling' ? 202 : 200);
});

// POST /api/v1/agent/tasks/:taskId/reconcile
// Saves what the caller's own runtime knows about unfinished work, and returns the task.
agentHistoryRoutes.post('/agent/tasks/:taskId/reconcile', async (c) => {
  const taskId = idParam(c, 'taskId');
  const authError = await authorizeTaskAccess(c, taskId, true);
  if (authError) return authError;

  const context = await recoveryContext(c, taskId);
  const problem = await reconcileTask(context);
  const task = await context.history.getTaskDetails(taskId);
  if (!task) return c.json({ error: 'Not Found', message: 'Agent task not found' }, 404);
  return c.json({
    ok: true,
    task: forUser(task, context.userId),
    ...(problem ? { unresolved: problem } : {}),
  });
});

// PATCH /api/v1/agent/tasks/:taskId/status
agentHistoryRoutes.patch('/agent/tasks/:taskId/status', async (c) => {
  const taskId = idParam(c, 'taskId');
  const authError = await authorizeTaskAccess(c, taskId, true);
  if (authError) return authError;

  const json = await readJson(c);
  if ('failure' in json) return json.failure;
  const parsed = UpdateTaskStatusSchema.safeParse(json.body);
  if (!parsed.success) return badRequest(c, problem(parsed.error));

  const { status, error } = parsed.data;
  const access = await authorizeRunReport(c, taskId, parsed.data.runId, true);
  if ('failure' in access) return access.failure;
  const { runId } = access;
  const saved = await getAgentHistoryService(c.env).updateTaskStatus(taskId, status, error, runId);
  if (!saved)
    return c.json(
      {
        error: 'Conflict',
        code: 'STATUS_NOT_APPLIED',
        message:
          status === 'awaiting_review'
            ? 'No saved change is waiting for review, or a newer status is already saved.'
            : 'A newer status of this task is already saved. It was not changed.',
      },
      409
    );
  return c.json({ ok: true });
});
