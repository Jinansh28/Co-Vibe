import { Hono, type Context } from 'hono';
import { ChangeSetAcceptBodySchema } from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import {
  getAgentHistoryService,
  isCancelling,
  replayableChange,
  settleReview,
  UNDECIDED,
  type ChangeSetRecord,
  type ChangeSetStatus,
  type IAgentHistoryService,
} from '../services/agentHistoryService.js';
import { getProjectService } from '../services/projectService.js';
import {
  RuntimeOfflineError,
  RuntimeRpcRemoteError,
  runtimeUnavailable,
  sendRuntimeRpc,
} from '../services/runtimeBridge.js';
import { ServiceUnavailableError, WriteError } from '../services/serviceErrors.js';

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

const NOT_CONFIRMED = 'CHANGESET_OUTCOME_UNKNOWN';
/** With these answers the runtime states that it has changed no file. */
const NOT_APPLIED = ['CHANGESET_UNAVAILABLE', 'INVALID_PARAMS', 'INVALID_WORKSPACE_ID'];

/** The approval of one person, which is saved before any file can change. */
class Approval {
  private constructor(
    private readonly history: IAgentHistoryService,
    private readonly changeSet: ChangeSetRecord,
    private readonly userId: string,
    /**
     * `resumed`: the same person approved it before, and the result was never confirmed.
     * `accepted`: it is final. This approval is only for the files on the person's own computer.
     */
    readonly kind: 'new' | 'resumed' | 'accepted'
  ) {}

  /** Of an approval and a rejection at the same moment, only one is saved. */
  static async save(history: IAgentHistoryService, changeSet: ChangeSetRecord, userId: string) {
    const { id } = changeSet;
    const to = { status: 'applying', decidedBy: userId } as const;
    if (await history.changeDecision(id, { status: UNDECIDED }, to))
      return new Approval(history, changeSet, userId, 'new');
    const latest = await history.getChangeSetById(id);
    if (latest?.status === 'accepted') return new Approval(history, changeSet, userId, 'accepted');
    if (latest?.status !== 'applying')
      throw new WriteError(
        'conflict',
        latest?.status === 'rejected'
          ? 'This change was already rejected, so it was not applied.'
          : 'This change was just changed by another request. Try again.'
      );
    if (latest.decidedBy !== userId)
      throw new WriteError(
        'conflict',
        'Another member has approved this change, and its result is not confirmed yet.'
      );
    return new Approval(history, changeSet, userId, 'resumed');
  }

  /** Part of every answer that leaves the approval without a confirmed result. */
  get unconfirmed(): { status?: 'applying' } {
    return this.kind === 'accepted' ? {} : { status: 'applying' };
  }

  /** Returns the failure, so the caller can say what has already happened. */
  async settle(status: ChangeSetStatus): Promise<WriteError | null> {
    if (this.kind === 'accepted') return null;
    const { history, userId } = this;
    const { id, taskId } = this.changeSet;
    const to = { status, decidedBy: status === 'pending' ? null : userId };
    try {
      const saved =
        (await history.changeDecision(id, { status: ['applying'], decidedBy: userId }, to)) ||
        // The files have the change, so this is true even if the approval was withdrawn.
        (status === 'accepted' && (await history.changeDecision(id, { status: UNDECIDED }, to))) ||
        (await history.getChangeSetById(id))?.status === status;
      if (!saved) return new WriteError('conflict');
    } catch (err) {
      if (err instanceof WriteError) return err;
      if (err instanceof ServiceUnavailableError) return new WriteError('not_saved');
      throw err;
    }
    await finishReview(history, taskId);
    return null;
  }
}

/** The decision is already saved. If this fails, the next check of the task completes it. */
async function finishReview(history: IAgentHistoryService, taskId: string): Promise<void> {
  await settleReview(history, taskId).catch((err: unknown) =>
    console.error('[database] The task status after a review was not saved', {
      error: err instanceof Error ? err.message : String(err),
    })
  );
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

  const approval = await Approval.save(historyService, changeSet, userId);
  if (approval.kind === 'new' && changeSet.runId) {
    const { runs } = await historyService.getTaskState(changeSet.taskId);
    if (isCancelling(runs.find((run) => run.id === changeSet.runId))) {
      await approval.settle('pending');
      return c.json(
        {
          error: 'Conflict',
          code: 'RUN_CANCELLING',
          message: 'The run is being cancelled. Decide about its changes once it has stopped.',
        },
        409
      );
    }
  }

  const conflicted = async (message: string) => {
    const unsaved = await approval.settle('conflicted');
    return c.json(
      { ok: false, success: false, status: 'conflicted', saved: !unsaved, message },
      409
    );
  };

  let result: { status?: string; filePath?: string; message?: string };
  try {
    // An accepted change is forwarded too. Another member may have accepted it on their computer
    // only, and the runtime of this user knows whether these files already hold it.
    result = await sendRuntimeRpc(c.env, changeSet.workspaceId, userId, 'changeset.accept', {
      changeSetId: id,
      acceptedHunks: parsed.data.acceptedHunks,
      expectedBaseRevision: parsed.data.expectedBaseRevision,
      changeSet: replayableChange(changeSet),
    });
  } catch (err) {
    if (err instanceof RuntimeRpcRemoteError && err.status === 409 && err.code !== NOT_CONFIRMED)
      return conflicted(err.message);
    const code = err instanceof RuntimeRpcRemoteError ? err.code : undefined;
    // An earlier attempt may have reached the runtime, so only a new approval is withdrawn here.
    const untouched =
      (err instanceof RuntimeOfflineError && approval.kind === 'new') ||
      (code !== undefined && NOT_APPLIED.includes(code));
    const withdrawn = untouched && !(await approval.settle('pending'));
    const open = withdrawn ? {} : approval.unconfirmed;
    const unavailable = runtimeUnavailable(err);
    if (unavailable) {
      const { body, status } = unavailable;
      // The website shows this message to the person who accepts the change.
      const message =
        err instanceof RuntimeOfflineError ? 'Workspace runtime is offline' : body.message;
      return c.json({ ...body, ...open, message }, status);
    }
    const message = err instanceof Error ? err.message : 'Failed to apply changeset on runtime';
    return code === NOT_CONFIRMED
      ? c.json({ error: 'Conflict', ...open, code, message }, 409)
      : c.json({ error: 'Bad Gateway', ...open, ...(code ? { code } : {}), message }, 502);
  }

  if (result?.status === 'conflicted')
    return conflicted(result.message || 'Merge conflict detected while applying changeset');

  if (result?.status !== 'accepted' && result?.status !== 'rejected') {
    return c.json(
      {
        error: 'Bad Gateway',
        ...approval.unconfirmed,
        message: 'Runtime did not confirm the changeset outcome',
      },
      502
    );
  }

  const applied = result.status === 'accepted';
  const unsaved = await approval.settle(result.status);
  if (unsaved)
    return c.json(
      {
        ok: false,
        success: false,
        applied,
        ...approval.unconfirmed,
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

  const refuse = (status: string | undefined) => {
    throw new WriteError(
      'conflict',
      status === 'applying'
        ? 'This change was approved and its result is not confirmed yet, so it was not rejected.'
        : 'This change was already accepted, so it was not rejected.'
    );
  };
  const rejected = {
    ok: true,
    success: true,
    status: 'rejected',
    message: 'Changeset rejected',
  };
  if (changeSet.status === 'rejected') return c.json(rejected);
  if (changeSet.status === 'accepted' || changeSet.status === 'applying') refuse(changeSet.status);

  try {
    await sendRuntimeRpc(c.env, changeSet.workspaceId, userId, 'changeset.reject', {
      changeSetId: id,
    });
  } catch (err) {
    // A rejection changes no files, so it can be saved without a runtime. It is not saved if the
    // runtime received it and its answer is missing.
    if (!(err instanceof RuntimeOfflineError)) {
      const unavailable = runtimeUnavailable(err);
      if (unavailable) return c.json(unavailable.body, unavailable.status);
      if (!(err instanceof RuntimeRpcRemoteError)) throw err;
      if (err.status === 409) return c.json({ error: 'Conflict', message: err.message }, 409);
      return c.json({ error: 'Bad Gateway', message: err.message }, 502);
    }
  }

  const to = { status: 'rejected', decidedBy: userId } as const;
  if (!(await historyService.changeDecision(id, { status: UNDECIDED }, to))) {
    const latest = await historyService.getChangeSetById(id);
    if (latest?.status !== 'rejected') refuse(latest?.status);
  }
  await finishReview(historyService, changeSet.taskId);
  return c.json(rejected);
});
