import {
  AgentRunReportSchema,
  AgentStatusReportSchema,
  type AgentRunReport,
  type AgentStatusParams,
} from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import {
  isCancelling,
  replayableChange,
  settleReview,
  startedByAnother,
  UNDECIDED,
  type ChangeSetStatus,
  type IAgentHistoryService,
  type RunState,
} from './agentHistoryService.js';
import { closeOperations, OperationRefused, savedOperations } from './agentOperations.js';
import { runtimeUnavailable, sendRuntimeRpc } from './runtimeBridge.js';
import { WriteError } from './serviceErrors.js';

/**
 * An approval is saved just before it is sent to the runtime. A younger one may still be on its
 * way, so the runtime not knowing it proves nothing yet.
 */
const APPROVAL_IN_TRANSIT_MS = 30_000;
/** Each round asks for the proposals that did not fit into the last answer. */
const MAX_ROUNDS = 20;

export interface RecoveryContext {
  env: Env['Bindings'] | undefined;
  history: IAgentHistoryService;
  workspaceId: string;
  taskId: string;
  /** The verified user. Only this person's own runtime is asked. */
  userId: string;
}

/** The saved state of a run after a request to stop it. `cancelling` has the reason in `code`. */
export interface CancelAnswer {
  status: string;
  code?: string;
  message: string;
}

const waiting = (code: string, message: string): CancelAnswer => ({
  status: 'cancelling',
  code,
  message,
});

/** A failed question to the runtime. It says nothing about what the runtime has done. */
function runtimeProblem(error: unknown): { code: string; message: string } {
  const unavailable = runtimeUnavailable(error);
  if (unavailable) return unavailable.body;
  if (error instanceof WriteError) throw error;
  console.error('[runtime] The state of an agent task could not be read', {
    error: error instanceof Error ? error.message : String(error),
  });
  return {
    code: 'RUNTIME_ERROR',
    message: 'The runtime could not answer this. Restart it if it is an older version.',
  };
}

const RUN_NOT_FOUND_HERE = {
  code: 'RUN_NOT_FOUND_HERE',
  message:
    'The connected computer does not know this run. It may still be active on the computer where it started.',
};

const savedAnswer = (status: string): CancelAnswer => ({
  status,
  message:
    status === 'cancelled'
      ? 'The run was cancelled.'
      : 'The run had already ended, so it was not cancelled.',
});

async function saveProposals(
  { history, taskId }: RecoveryContext,
  run: RunState,
  { proposals = [] }: AgentRunReport
): Promise<string[]> {
  for (const proposal of proposals)
    await history.saveChangeSet(
      taskId,
      run.id,
      JSON.stringify(proposal),
      [proposal.filePath],
      proposal.changeSetId
    );
  return proposals.map(({ changeSetId }) => changeSetId);
}

/** Saves the end of a run if the runtime confirms it, and returns what is saved then. */
async function saveResult(
  { env, history, taskId }: RecoveryContext,
  run: RunState,
  { state, message }: AgentRunReport
): Promise<CancelAnswer> {
  if (state === 'not_started') {
    if (run.status !== 'created')
      return waiting(RUN_NOT_FOUND_HERE.code, RUN_NOT_FOUND_HERE.message);
    state = 'cancelled';
    message = 'The run was cancelled before it started.';
  }
  if (state === 'running' || state === 'cancelling' || state === 'unknown')
    return waiting('STILL_STOPPING', message ?? 'The agent has not stopped yet.');

  await history
    .saveRunResult(taskId, run.id, message || `The run is ${state}.`)
    .catch((error: unknown) => {
      // The first result of a run is already saved, and it stays.
      if (!(error instanceof WriteError) || error.outcome !== 'conflict') throw error;
    });
  await history.updateTaskStatus(taskId, state, state === 'failed' ? message : undefined, run.id);
  await closeOperations(env, run.id);
  const { runs } = await history.getTaskState(taskId);
  const ended = runs.find(({ id }) => id === run.id);
  if (ended && !ended.completedAt)
    return waiting(
      'CHANGE_BEING_APPLIED',
      'The agent has stopped, but an approved change of this run has no confirmed result yet.'
    );
  return savedAnswer(ended?.status ?? state);
}

/** Safe to repeat. The runtime stops a run once, however often it is asked. */
async function sendCancel(
  { env, workspaceId, userId }: RecoveryContext,
  runId: string
): Promise<AgentRunReport> {
  const answer = await sendRuntimeRpc(env, workspaceId, userId, 'agent.cancel', { runId });
  return AgentRunReportSchema.parse(answer);
}

async function deliverCancel(context: RecoveryContext, run: RunState): Promise<CancelAnswer> {
  let report: AgentRunReport;
  try {
    report = await sendCancel(context, run.id);
  } catch (error) {
    const { code, message } = runtimeProblem(error);
    return waiting(code, `The cancellation is saved but not confirmed. ${message}`);
  }
  return saveResult(context, run, report);
}

/** Saves the request first, so it survives whatever happens next. */
export async function cancelAgentRun(
  context: RecoveryContext,
  runId: string
): Promise<CancelAnswer | 'unknown_run' | 'not_yours'> {
  const { history, taskId, userId } = context;
  const { runs } = await history.getTaskState(taskId);
  const run = runs.find(({ id }) => id === runId);
  if (!run) return 'unknown_run';
  if (run.completedAt) return savedAnswer(run.status);
  if (startedByAnother(run, userId)) return 'not_yours';
  await history.requestCancel(taskId, runId);
  await closeOperations(context.env, runId);
  return deliverCancel(context, run);
}

/**
 * Compares unfinished runs and changes with what the caller's own runtime knows, and saves only
 * what is certain. It never starts a run and never applies a change. Returns the reason if
 * something could not be checked.
 */
export async function reconcileTask(
  context: RecoveryContext
): Promise<{ code: string; message: string } | undefined> {
  const { env, history, workspaceId, taskId, userId } = context;
  const task = await history.getTaskState(taskId);
  const openRuns = task.runs.filter((run) => !run.completedAt && !startedByAnother(run, userId));
  const changes = task.changes.filter(
    ({ status, decidedBy }) =>
      UNDECIDED.includes(status as ChangeSetStatus) ||
      (status === 'applying' && decidedBy === userId)
  );
  const operations = savedOperations(env);
  // The newest ones. Their outputs have to fit into one answer of the runtime.
  const started = ((await operations?.unconfirmed(taskId, userId)) ?? []).slice(-20);
  if (!openRuns.length && !changes.length && !started.length) return undefined;

  // The full patch is only needed to settle an interrupted application.
  const changeSets: NonNullable<AgentStatusParams['changeSets']> = [];
  for (const { id, status } of changes) {
    const record = status === 'applying' ? await history.getChangeSetById(id) : null;
    changeSets.push({ ...(record ? replayableChange(record) : {}), changeSetId: id });
  }

  // Before the questions, so that a run which a crash left behind ends as cancelled. Its result is
  // saved below, after its proposals and the decisions that it waits for.
  try {
    for (const run of openRuns) if (isCancelling(run)) await sendCancel(context, run.id);
  } catch (error) {
    return runtimeProblem(error);
  }

  let problem: { code: string; message: string } | undefined;
  let asked = openRuns;
  const saved = new Map(
    openRuns.map((run) => [
      run.id,
      task.changes.filter(({ runId }) => runId === run.id).map(({ id }) => id),
    ])
  );
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let answer;
    try {
      const runs = asked.map(({ id }) => ({ runId: id, savedChangeSets: saved.get(id) }));
      const params: AgentStatusParams = round
        ? { runs }
        : { runs, changeSets, operations: started };
      answer = AgentStatusReportSchema.parse(
        await sendRuntimeRpc(env, workspaceId, userId, 'agent.status', params)
      );
    } catch (error) {
      return runtimeProblem(error);
    }

    // Decisions first, because the end of a cancelled run waits for them.
    for (const change of round ? [] : changes) {
      const state = answer.changeSets[change.id];
      const mine = {
        status: [change.status as ChangeSetStatus],
        decidedBy: change.decidedBy ?? undefined,
      };
      const sentLongAgo = Date.now() - Date.parse(change.updatedAt) > APPROVAL_IN_TRANSIT_MS;
      if (state === 'accepted')
        await history.changeDecision(change.id, mine, { status: 'accepted', decidedBy: userId });
      else if (state === 'none' && change.status === 'applying' && sentLongAgo)
        await history.changeDecision(change.id, mine, { status: 'pending', decidedBy: null });
      else if (change.status === 'applying')
        problem = {
          code: 'CHANGESET_OUTCOME_UNKNOWN',
          message:
            state === 'interrupted'
              ? 'Applying a change was interrupted, and the files do not show whether it is complete. ' +
                'Restore or complete the affected files, then check again.'
              : 'An approved change has no confirmed result yet. Check again shortly.',
        };
    }

    for (const { operationId, claimId } of round ? [] : started) {
      const result = answer.operations[operationId];
      if (!result || result === 'running') continue;
      try {
        await operations!.finish({ userId, workspaceId }, operationId, { claimId, ...result });
      } catch (error) {
        // The runtime saved its result in the meantime.
        if (!(error instanceof OperationRefused)) throw error;
        continue;
      }
      if (result.status === 'unknown')
        problem = {
          code: 'OPERATION_OUTCOME_UNKNOWN',
          message: 'Nobody can confirm how a command ended. It was not repeated.',
        };
    }

    const incomplete: RunState[] = [];
    for (const run of asked) {
      const report = answer.runs[run.id];
      if (!report) continue;
      saved.get(run.id)!.push(...(await saveProposals(context, run, report)));
      if (report.more) incomplete.push(run);
      else if (report.state === 'unknown') {
        // Not final. It says that nobody can tell how the run is going.
        await history.updateTaskStatus(taskId, 'interrupted', undefined, run.id);
        problem = RUN_NOT_FOUND_HERE;
      } else if (report.state === 'running' && !isCancelling(run)) {
        await history.noteProgress(taskId, run.id);
        if (task.status === 'interrupted')
          await history.updateTaskStatus(taskId, 'executing', undefined, run.id);
      } else {
        const { status, code, message } = await saveResult(context, run, report);
        if (status === 'cancelling' && code) problem = { code, message };
      }
    }
    asked = incomplete;
    if (!asked.length) break;
  }

  await settleReview(history, taskId);
  return problem;
}
