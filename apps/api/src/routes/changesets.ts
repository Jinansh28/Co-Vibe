import { Hono, type Context } from 'hono';
import { ChangeSetAcceptBodySchema } from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import {
  getAgentHistoryService,
  type ChangeSetStatus,
  type IAgentHistoryService,
} from '../services/agentHistoryService.js';
import { getProjectService } from '../services/projectService.js';
import {
  runtimeBridge,
  RuntimeOfflineError,
  RuntimeRpcRemoteError,
  RuntimeTimeoutError,
  sendRuntimeRpc,
} from '../services/runtimeBridge.js';
import { WriteError } from '../services/serviceErrors.js';

export const changesetRoutes = new Hono<Env>();

async function authorizeChangeSetMutation(c: Context<Env>, changeSetId: string) {
  const authUser = c.get('authUser');
  const historyService = getAgentHistoryService(c.env);
  const changeSet = await historyService.getChangeSetById(changeSetId);

  if (!changeSet) {
    return {
      errorResponse: c.json({ error: 'Not Found', message: 'ChangeSet not found' }, 404),
    };
  }

  const membership = await getProjectService(c.env).checkWorkspaceMembership(
    changeSet.workspaceId,
    authUser.sub
  );

  if (membership.status === 'invalid_id') {
    return {
      errorResponse: c.json(
        { error: 'Bad Request', message: 'Invalid workspace UUID format' },
        400
      ),
    };
  }
  if (membership.status === 'not_found') {
    return {
      errorResponse: c.json({ error: 'Not Found', message: 'Workspace not found' }, 404),
    };
  }
  if (membership.status === 'forbidden') {
    return {
      errorResponse: c.json(
        { error: 'Forbidden', message: 'User is not a member of this workspace project' },
        403
      ),
    };
  }
  if (membership.role === 'viewer') {
    return {
      errorResponse: c.json(
        { error: 'Forbidden', message: 'Viewer role cannot accept or reject changesets' },
        403
      ),
    };
  }

  return { changeSet, historyService };
}

/** Saves what the runtime has already done. Returns the failure, so the caller can explain it. */
async function saveDecision(
  service: IAgentHistoryService,
  changeSetId: string,
  status: ChangeSetStatus
): Promise<WriteError | null> {
  try {
    await service.updateChangeSetStatus(changeSetId, status);
    return null;
  } catch (err) {
    if (err instanceof WriteError) return err;
    throw err;
  }
}

changesetRoutes.post('/:id/accept', async (c) => {
  const id = c.req.param('id');

  let rawBody: unknown = {};
  const rawText = await c.req.text();
  if (rawText.trim().length > 0) {
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return c.json({ error: 'Bad Request', message: 'Invalid JSON payload' }, 400);
    }
  }

  const parsed = ChangeSetAcceptBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      {
        error: 'Bad Request',
        message: parsed.error.errors[0]?.message || 'Validation failed',
        details: parsed.error.format(),
      },
      400
    );
  }

  const authz = await authorizeChangeSetMutation(c, id);
  if (authz.errorResponse) return authz.errorResponse;

  const { changeSet, historyService } = authz;
  const userId = c.get('authUser').sub;

  // An accepted change is forwarded too. Another member may have accepted it on their computer
  // only, and the runtime of this user knows whether these files already hold it.
  if (!runtimeBridge.hasConnection(changeSet.workspaceId, userId))
    return c.json({ error: 'Service Unavailable', message: 'Workspace runtime is offline' }, 503);

  const conflicted = async (message: string) => {
    const unsaved = await saveDecision(historyService, id, 'conflicted');
    return c.json(
      { ok: false, success: false, status: 'conflicted', saved: !unsaved, message },
      409
    );
  };

  let result: { status?: string; filePath?: string; message?: string };
  try {
    result = await sendRuntimeRpc(changeSet.workspaceId, userId, 'changeset.accept', {
      changeSetId: id,
      acceptedHunks: parsed.data.acceptedHunks,
      expectedBaseRevision: parsed.data.expectedBaseRevision,
      changeSet,
    });
  } catch (err) {
    if (err instanceof RuntimeRpcRemoteError && err.status === 409) return conflicted(err.message);
    if (err instanceof RuntimeOfflineError) {
      return c.json({ error: 'Service Unavailable', message: err.message }, 503);
    }
    if (err instanceof RuntimeTimeoutError) {
      return c.json({ error: 'Gateway Timeout', message: err.message }, 504);
    }
    return c.json(
      {
        error: 'Bad Gateway',
        message: err instanceof Error ? err.message : 'Failed to apply changeset on runtime',
      },
      502
    );
  }

  if (result?.status === 'conflicted')
    return conflicted(result.message || 'Merge conflict detected while applying changeset');

  if (result?.status !== 'accepted' && result?.status !== 'rejected') {
    return c.json(
      { error: 'Bad Gateway', message: 'Runtime did not confirm the changeset outcome' },
      502
    );
  }

  const applied = result.status === 'accepted';
  const unsaved = await saveDecision(historyService, id, result.status);
  if (unsaved)
    return c.json(
      {
        ok: false,
        success: false,
        applied,
        error: unsaved.toJSON().error,
        code: 'DECISION_NOT_SAVED',
        message: applied
          ? 'The change was applied to your files, but Co-Vibe could not confirm that your ' +
            'decision was saved. Accept it again to save it. It will not be applied twice.'
          : unsaved.message,
      },
      unsaved.status
    );

  return c.json({
    ok: true,
    success: true,
    status: result.status,
    ...(result.filePath ? { filePath: result.filePath } : {}),
    message: applied ? 'Changeset accepted' : 'Changeset rejected',
  });
});

changesetRoutes.post('/:id/reject', async (c) => {
  const id = c.req.param('id');
  const authz = await authorizeChangeSetMutation(c, id);
  if (authz.errorResponse) return authz.errorResponse;

  const { changeSet, historyService } = authz;
  const userId = c.get('authUser').sub;

  if (changeSet.status === 'accepted')
    throw new WriteError('conflict', 'This change was already accepted, so it was not rejected.');

  if (runtimeBridge.hasConnection(changeSet.workspaceId, userId)) {
    try {
      await sendRuntimeRpc(changeSet.workspaceId, userId, 'changeset.reject', {
        changeSetId: id,
      });
    } catch (err) {
      if (err instanceof RuntimeTimeoutError) {
        return c.json({ error: 'Gateway Timeout', message: err.message }, 504);
      }
      if (err instanceof RuntimeRpcRemoteError) {
        if (err.status === 409) return c.json({ error: 'Conflict', message: err.message }, 409);
        return c.json({ error: 'Bad Gateway', message: err.message }, 502);
      }
    }
  }

  await historyService.updateChangeSetStatus(id, 'rejected');

  return c.json({
    ok: true,
    success: true,
    status: 'rejected',
    message: 'Changeset rejected',
  });
});
