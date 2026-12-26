import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  classifyCommand,
  hidesScript,
  MAX_OPERATIONS_PER_RUN,
  operationDigest,
  OPERATION_DECISION_MS,
  OPERATION_POLICY_VERSION,
  OPERATION_START_MS,
  OPERATION_TRANSITIONS,
  type Operation,
  type OperationCategory,
  type OperationProposal,
  type OperationResult,
  type OperationStatus,
  type OperationView,
  type RuntimeGrant,
} from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import {
  getAgentHistoryService,
  isCancelling,
  type IAgentHistoryService,
  type RunState,
} from './agentHistoryService.js';
import {
  databaseFetch,
  databaseSettings,
  requireMemoryAllowed,
  useMemoryForMissingTable,
} from './database.js';
import { assertQueryAvailable, assertWritten, ServiceUnavailableError } from './serviceErrors.js';

/** The trigger of migration 012 refused a change that its rules do not allow. */
const RULE_VIOLATION = 'CVOP1';
const TABLE = 'agent_operations';

interface OperationRow {
  id: string;
  workspace_id: string;
  task_id: string;
  run_id: string;
  requested_by: string;
  runtime_id: string;
  proposal: OperationProposal;
  digest: string;
  category: OperationCategory;
  reason: string | null;
  status: OperationStatus;
  expires_at: string;
  decided_by: string | null;
  decided_at: string | null;
  claim_id: string | null;
  exit_code: number | null;
  output: string | null;
  created_at: string;
}

/** A request about an operation that was refused. Its message is safe to show. */
export class OperationRefused extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 422,
    readonly code: string,
    message: string,
    readonly operation?: Operation
  ) {
    super(message);
    this.name = 'OperationRefused';
  }
}
const notFound = () => new OperationRefused(404, 'OPERATION_NOT_FOUND', 'Operation not found.');

let cached: { key: string; client: SupabaseClient } | undefined;

/** There is no copy in memory: without the database nothing can be approved, so nothing runs. */
function database(env?: Env['Bindings']): SupabaseClient {
  const settings = databaseSettings(env);
  if (!settings) throw new ServiceUnavailableError('agent operations');
  const key = `${settings.url}::${settings.key}`;
  if (cached?.key !== key)
    cached = {
      key,
      client: createClient(settings.url, settings.key, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: databaseFetch },
      }),
    };
  return cached.client;
}

/** Nothing in development without a database, because nothing could be saved there. */
export function savedOperations(env?: Env['Bindings']): AgentOperations | undefined {
  if (databaseSettings(env)) return new AgentOperations(env);
  requireMemoryAllowed(env);
  return undefined;
}

/**
 * For a run that has ended or is being cancelled. That is saved first and already prevents every
 * start, so a failure here only leaves an old question on the screen until its time is over.
 */
export async function closeOperations(env: Env['Bindings'] | undefined, runId: string) {
  try {
    await savedOperations(env)?.cancelWaiting(runId);
  } catch (error) {
    console.error('[operations] Waiting operations could not be closed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const isLate = (row: OperationRow) =>
  (row.status === 'pending' || row.status === 'approved') &&
  Date.parse(row.expires_at) <= Date.now();

const toOperation = (row: OperationRow): Operation => ({
  ...row.proposal,
  digest: row.digest,
  category: row.category,
  // True even if nobody has saved it yet.
  status: isLate(row) ? 'expired' : row.status,
  reason: row.reason,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  decidedAt: row.decided_at,
  exitCode: row.exit_code,
  output: row.output ?? '',
});

export class AgentOperations {
  private readonly history: IAgentHistoryService;
  private readonly client: SupabaseClient;

  constructor(private readonly env?: Env['Bindings']) {
    this.client = database(env);
    this.history = getAgentHistoryService(env);
  }

  private async rows(column: 'id' | 'run_id' | 'task_id', value: string): Promise<OperationRow[]> {
    const { data, error } = await this.client
      .from(TABLE)
      .select('*')
      .eq(column, value)
      .order('created_at', { ascending: true });
    // Only in development: without its table, no operation was ever saved. Saving one still fails.
    if (error && useMemoryForMissingTable(error, this.env)) return [];
    assertQueryAvailable('read agent operations', error);
    return (data ?? []) as OperationRow[];
  }

  /** Changes the status only if it still is what the caller saw, in one step. */
  private async move(
    row: Pick<OperationRow, 'id' | 'status'>,
    status: OperationStatus,
    change: Partial<OperationRow> & { started_at?: string; finished_at?: string } = {}
  ): Promise<boolean> {
    if (!OPERATION_TRANSITIONS[row.status].includes(status)) return false;
    let query = this.client
      .from(TABLE)
      .update({ ...change, status })
      .eq('id', row.id)
      .eq('status', row.status);
    if (status === 'approved' || status === 'executing')
      query = query.gt('expires_at', new Date().toISOString());
    const answer = await query.select('id');
    if (answer.error?.code === RULE_VIOLATION) return false;
    assertWritten(`save agent operation as ${status}`, answer);
    return Boolean(answer.data?.length);
  }

  /** The saved row, after a passed time limit was saved too. */
  private async current(id: string): Promise<OperationRow | undefined> {
    const [row] = await this.rows('id', id);
    if (!row || !isLate(row)) return row;
    await this.move(row, 'expired');
    return (await this.rows('id', id))[0];
  }

  /** The run must be open and must belong to this person. An unnamed older run is not enough. */
  private async ownOpenRun(taskId: string, runId: string, userId: string): Promise<RunState> {
    const { runs } = await this.history.getTaskState(taskId);
    const run = runs.find(({ id }) => id === runId);
    if (!run || run.startedBy !== userId)
      throw new OperationRefused(
        403,
        'NOT_YOUR_RUN',
        'This run is not saved as a run of the person whose computer this is.'
      );
    if (run.completedAt || isCancelling(run))
      throw new OperationRefused(409, 'RUN_NOT_ACTIVE', 'This run has ended or is being stopped.');
    return run;
  }

  /** Saves an operation before anybody can approve it. Safe to repeat. */
  async register(grant: RuntimeGrant, proposal: OperationProposal): Promise<Operation> {
    if (proposal.workspaceId !== grant.workspaceId || proposal.runtimeId !== grant.sub)
      throw new OperationRefused(403, 'WRONG_RUNTIME', 'This belongs to another computer.');
    if (proposal.policyVersion !== OPERATION_POLICY_VERSION)
      throw new OperationRefused(422, 'POLICY_VERSION', 'Update the runtime. Its rules are older.');
    if ((await this.history.getTaskWorkspaceId(proposal.taskId)) !== grant.workspaceId)
      throw new OperationRefused(403, 'TASK_NOT_SAVED', 'This conversation is not saved.');
    await this.ownOpenRun(proposal.taskId, proposal.runId, grant.userId);

    const digest = await operationDigest(proposal);
    const same = (row: OperationRow | undefined) => {
      if (row?.id !== proposal.id) return undefined;
      if (row.digest !== digest || row.requested_by !== grant.userId)
        throw new OperationRefused(409, 'OPERATION_CHANGED', 'This ID names another operation.');
      return toOperation(row);
    };
    const earlier = await this.rows('run_id', proposal.runId);
    const repeated = same(earlier.find(({ id }) => id === proposal.id));
    if (repeated) return repeated;
    if (earlier.length >= MAX_OPERATIONS_PER_RUN)
      throw new OperationRefused(
        409,
        'TOO_MANY_OPERATIONS',
        `One run can ask for ${MAX_OPERATIONS_PER_RUN} commands.`
      );
    for (const row of earlier) if (isLate(row)) await this.move(row, 'expired');

    const { category, policy, reason } = classifyCommand(proposal.command);
    if (policy !== 'refused' && hidesScript(proposal.command, proposal.preview.scripts))
      throw new OperationRefused(
        422,
        'SCRIPT_NOT_SHOWN',
        'This command starts a script that cannot be shown, so nobody can approve it.'
      );
    const now = Date.now();
    const answer = await this.client.from(TABLE).insert({
      id: proposal.id,
      workspace_id: proposal.workspaceId,
      task_id: proposal.taskId,
      run_id: proposal.runId,
      requested_by: grant.userId,
      runtime_id: grant.sub,
      proposal,
      digest,
      category,
      reason: reason ?? null,
      status: policy === 'refused' ? 'denied' : 'pending',
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + OPERATION_DECISION_MS).toISOString(),
    });
    if (answer.error?.code === '23505') {
      const saved = same(await this.current(proposal.id));
      if (saved) return saved;
      throw new OperationRefused(
        409,
        'OPERATION_WAITING',
        'Another command of this run is waiting or running.'
      );
    }
    if (answer.error?.code === RULE_VIOLATION)
      throw new OperationRefused(409, 'RUN_NOT_ACTIVE', 'This run has ended or is being stopped.');
    assertWritten('save agent operation', answer);
    const [row] = await this.rows('id', proposal.id);
    if (!row) throw notFound();
    return toOperation(row);
  }

  /** Only for the computer that asked. */
  private async ofRuntime(grant: RuntimeGrant, id: string): Promise<OperationRow> {
    const row = await this.current(id);
    if (
      !row ||
      row.requested_by !== grant.userId ||
      row.runtime_id !== grant.sub ||
      row.workspace_id !== grant.workspaceId
    )
      throw notFound();
    return row;
  }

  async forRuntime(grant: RuntimeGrant, id: string): Promise<Operation> {
    return toOperation(await this.ofRuntime(grant, id));
  }

  async workspaceOf(id: string): Promise<string | undefined> {
    return (await this.rows('id', id))[0]?.workspace_id;
  }

  /** Repeating the same decision gives the same answer. The first decision always stays. */
  async decide(
    userId: string,
    id: string,
    digest: string,
    decision: 'approved' | 'rejected'
  ): Promise<OperationView> {
    let row = await this.current(id);
    if (!row) throw notFound();
    if (row.requested_by !== userId)
      throw new OperationRefused(
        403,
        'NOT_YOUR_RUN',
        'Only the person who started this run can decide, because it uses their computer.'
      );
    if (row.digest !== digest)
      throw new OperationRefused(
        409,
        'OPERATION_CHANGED',
        'This is not the operation that you saw.',
        toOperation(row)
      );
    if (row.status === 'pending') {
      if (decision === 'approved') await this.ownOpenRun(row.task_id, row.run_id, userId);
      const now = Date.now();
      await this.move(row, decision, {
        decided_by: userId,
        decided_at: new Date(now).toISOString(),
        ...(decision === 'approved'
          ? { expires_at: new Date(now + OPERATION_START_MS).toISOString() }
          : {}),
      });
      row = (await this.current(id)) ?? row;
    }
    // An approval that ended without a start is not confirmed again.
    const approved =
      row.decided_by === userId && !['rejected', 'expired', 'cancelled'].includes(row.status);
    if (decision === 'approved' ? !approved : row.status !== 'rejected')
      throw new OperationRefused(
        409,
        'ALREADY_DECIDED',
        row.status === 'pending'
          ? 'The decision was not saved, because the run or its time has ended.'
          : `This cannot be decided any more. It is already ${row.status}.`,
        toOperation(row)
      );
    return this.view(row, userId);
  }

  /**
   * Turns one approval into one start. The start is saved first and the cancellation is read
   * afterwards. A cancellation does it the other way round, so one always sees the other. The
   * database also locks the run, so there the two cannot overlap at all.
   */
  async claim(
    grant: RuntimeGrant,
    id: string,
    { claimId, digest }: { claimId: string; digest: string }
  ): Promise<Operation> {
    let row = await this.ofRuntime(grant, id);
    if (row.digest !== digest)
      throw new OperationRefused(409, 'OPERATION_CHANGED', 'This is not what was approved.');
    if (row.status === 'approved') {
      await this.ownOpenRun(row.task_id, row.run_id, grant.userId);
      const started_at = new Date().toISOString();
      await this.move(row, 'executing', { claim_id: claimId, started_at });
      row = await this.ofRuntime(grant, id);
    }
    if (row.status !== 'executing' || row.claim_id !== claimId)
      throw new OperationRefused(
        409,
        'NOT_APPROVED',
        `This cannot start. It is ${toOperation(row).status}.`,
        toOperation(row)
      );
    try {
      await this.ownOpenRun(row.task_id, row.run_id, grant.userId);
    } catch (error) {
      if (error instanceof OperationRefused)
        await this.move(row, 'stopped', { finished_at: new Date().toISOString() });
      throw error;
    }
    return toOperation(row);
  }

  /**
   * Saves how a claimed operation ended. The claim proves that the report comes from the computer
   * that ran it. It needs no current write access, because it only completes the record.
   */
  async finish(
    owner: Pick<RuntimeGrant, 'userId' | 'workspaceId'>,
    id: string,
    { claimId, status, exitCode, output }: OperationResult & { claimId: string }
  ): Promise<Operation> {
    const find = async () => {
      const row = await this.current(id);
      if (
        !row ||
        row.requested_by !== owner.userId ||
        row.workspace_id !== owner.workspaceId ||
        row.claim_id !== claimId
      )
        throw notFound();
      return row;
    };
    let row = await find();
    if (row.status === 'executing' || (row.status === 'unknown' && status !== 'unknown')) {
      await this.move(row, status, {
        exit_code: exitCode,
        output,
        ...(status === 'unknown' ? {} : { finished_at: new Date().toISOString() }),
      });
      row = await find();
    }
    if (row.status !== status)
      throw new OperationRefused(
        409,
        'RESULT_ALREADY_SAVED',
        `Another result is already saved: ${row.status}.`
      );
    return toOperation(row);
  }

  /**
   * Nothing of a run that has ended or is being cancelled may start any more. The second round is
   * for an approval at the same moment. The runtime stops a start that was faster.
   */
  async cancelWaiting(runId: string): Promise<void> {
    for (let round = 0; round < 2; round++)
      for (const row of await this.rows('run_id', runId))
        if (row.status === 'pending' || row.status === 'approved')
          await this.move(row, isLate(row) ? 'expired' : 'cancelled');
  }

  /** Started on this person's computer, without a confirmed end. */
  async unconfirmed(taskId: string, userId: string) {
    return (await this.rows('task_id', taskId))
      .filter((row) => row.requested_by === userId && row.claim_id)
      .filter(({ status }) => status === 'executing' || status === 'unknown')
      .map(({ id, run_id, claim_id }) => ({
        operationId: id,
        runId: run_id,
        claimId: claim_id as string,
      }));
  }

  async listForTask(taskId: string, userId: string): Promise<OperationView[]> {
    return (await this.rows('task_id', taskId)).map((row) => this.view(row, userId));
  }

  private view(row: OperationRow, userId: string): OperationView {
    return { ...toOperation(row), yours: row.requested_by === userId };
  }
}
