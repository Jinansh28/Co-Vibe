import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { SavedChangeSet } from '@co-vibe/protocol';
import type { Env } from '../middleware/auth.js';
import { assertQueryAvailable, assertWritten, WriteError } from './serviceErrors.js';
import { databaseFetch, requireMemoryAllowed, useMemoryForMissingTable } from './database.js';

function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

let lastTimestamp = 0;
function getMonotonicIsoString(): string {
  let now = Date.now();
  if (now <= lastTimestamp) {
    now = lastTimestamp + 1;
  }
  lastTimestamp = now;
  return new Date(now).toISOString();
}

export interface AgentTaskSummary {
  id: string;
  workspaceId: string;
  prompt: string;
  status: string;
  /** The newest run has an open cancellation request. It may still be working. */
  cancelling?: boolean;
  createdAt: string;
  runCount: number;
  hasDiff: boolean;
  changedFiles?: string[];
}

export interface SavedChange {
  id: string;
  runId?: string;
  patch: string;
  changedFiles: string[];
  status: string;
  decidedBy?: string;
  diffData?: any;
}

export interface AgentTaskDetails extends AgentTaskSummary {
  runs: any[];
  toolCalls: any[];
  conversations: Array<{ role: string; content: string; tool_calls?: any }>;
  /** The newest one. */
  changeSet?: SavedChange | null;
  /** All of them, oldest first. */
  changeSets: SavedChange[];
}

export interface ChangeSetRecord {
  id: string;
  taskId: string;
  runId?: string;
  workspaceId: string;
  baseRevision: string;
  status: string;
  /** The person whose approval or rejection is saved. */
  decidedBy?: string;
  patch: string;
  changedFiles: string[];
}

export const AGENT_TASK_STATUSES = [
  'created',
  'planning',
  'executing',
  'validating',
  'needs_fix',
  'awaiting_review',
  'accepted',
  'rejected',
  'failed',
  'completed',
  'cancelled',
  'interrupted',
] as const;

export type ChangeSetStatus =
  'pending' | 'applying' | 'accepted' | 'rejected' | 'stale' | 'conflicted';
/** A person can still approve or reject these. */
export const UNDECIDED: ChangeSetStatus[] = ['pending', 'stale', 'conflicted'];

/** A saved proposal is the JSON that the runtime sent, or a plain Git patch. */
function parseProposal(patch: string | undefined): Record<string, any> | undefined {
  try {
    const value: unknown = JSON.parse(patch || '');
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}

function baseRevisionOf(patch: string): string {
  const revision: unknown = parseProposal(patch)?.baseRevision;
  return typeof revision === 'string' && /^[0-9a-f]{7,64}$/i.test(revision) ? revision : 'HEAD';
}

/** What a runtime needs to apply a saved change, even if it has forgotten its own proposal. */
export function replayableChange(change: ChangeSetRecord): SavedChangeSet {
  const { taskId, changedFiles, baseRevision, patch } = change;
  const proposal = parseProposal(patch);
  if (!proposal) return { taskId, changedFiles, baseRevision, patch };
  const { filePath, originalContent, originalExists, modifiedContent } = proposal;
  return proposal.patch
    ? { taskId, changedFiles, filePath, baseRevision, patch: proposal.patch }
    : { taskId, changedFiles, filePath, originalContent, originalExists, modifiedContent };
}

/** A progress event from the runtime, as the browser passes it on. */
export interface ProgressEvent {
  state?: string;
  stepName?: string;
  message?: string;
  diffData?: { changeSetId?: string; filePath?: string; [detail: string]: unknown };
  /** The same for the start and the result of one tool call. */
  toolCallId?: string;
}

interface ToolCall {
  id?: string;
  toolName: string;
  /** Missing until the tool has returned. */
  result?: string;
}

/** IDs that the caller chose. Repeating a request with the same IDs never saves it twice. */
export interface NewTaskIds {
  taskId?: string;
  runId?: string;
  /** The verified user. Only this person's runtime can have the run. */
  startedBy?: string;
}

/** Task statuses that end a run, and what they say about it. */
const RUN_RESULT: Record<string, 'completed' | 'failed' | 'cancelled'> = {
  completed: 'completed',
  accepted: 'completed',
  rejected: 'failed',
  failed: 'failed',
  cancelled: 'cancelled',
};

const EVENT_STATUS: Record<string, string> = {
  PLANNING: 'planning',
  EXECUTING: 'executing',
  REPAIRING: 'needs_fix',
  AWAITING_APPROVAL: 'awaiting_review',
  SUCCESS: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

const DEFAULT_RESULT: Record<string, string> = {
  SUCCESS: 'Task completed successfully.',
  FAILED: 'Task failed.',
  CANCELLED: 'Task cancelled.',
};

export interface RunState {
  id: string;
  /** `created` until the runtime has reported anything. */
  status: string;
  /** Set once the run has a result, which is then final. */
  completedAt?: string | null;
  startedBy?: string | null;
  cancelRequestedAt?: string | null;
}

export interface TaskState {
  status: string;
  /** Newest first. */
  runs: RunState[];
  changes: Array<{
    id: string;
    runId?: string | null;
    status: string;
    decidedBy?: string | null;
    updatedAt: string;
  }>;
}

export const isCancelling = (run: RunState | undefined) =>
  Boolean(run?.cancelRequestedAt && !run.completedAt);

/** Runs from before migration 011 name nobody, so every editor may still complete them. */
export const startedByAnother = (run: RunState, userId: string | undefined) =>
  Boolean(run.startedBy && run.startedBy !== userId);

/**
 * An approval saves itself first and then looks for a cancellation. This looks the other way
 * round, so at least one of the two always sees the other.
 */
const stillApplies = (task: TaskState, status: string, run: RunState | undefined) =>
  status === 'cancelled' &&
  task.changes.some((change) => change.runId === run?.id && change.status === 'applying');

/** What the decisions about its changes say about a task whose run has ended. */
function reviewResult({ changes }: TaskState): string {
  const statuses = new Set(changes.map(({ status }) => status));
  // A person has to decide, or an approved change has no confirmed result yet.
  if ([...statuses].some((status) => status !== 'accepted' && status !== 'rejected'))
    return 'awaiting_review';
  const [only] = statuses;
  return statuses.size === 1 ? only : 'completed';
}

/**
 * Decides whether a status may replace the saved one. Only the newest run speaks for its task,
 * and only until it has ended, so a delayed request cannot bring back an older status.
 */
function statusApplies(task: TaskState, status: string, runId?: string): boolean {
  const newest = task.runs[0];
  if (runId && newest?.id !== runId) return false;
  // Asking for a review of a change that was not saved would be misleading.
  if (status === 'awaiting_review' && reviewResult(task) !== 'awaiting_review') return false;
  if (!newest?.completedAt) return true;
  const isReview = (value: string) => value === 'accepted' || value === 'rejected';
  if (isReview(status)) return newest.status !== 'cancelled';
  // Repeating the result of the run is allowed, in case its status was not saved the first time.
  const result = status === 'awaiting_review' ? 'completed' : RUN_RESULT[status];
  return !isReview(task.status) && result === newest.status;
}

const statusFor = (task: TaskState, status: string) =>
  status === 'completed' ? reviewResult(task) : status;

/** Once every change of a finished run is decided, the task says so. */
export async function settleReview(history: IAgentHistoryService, taskId: string): Promise<void> {
  const task = await history.getTaskState(taskId);
  if (task.status !== 'awaiting_review' || !task.runs[0]?.completedAt) return;
  const status = reviewResult(task);
  if (status !== 'awaiting_review') await history.updateTaskStatus(taskId, status);
}

const unknownRun = () => new WriteError('conflict', 'This run does not belong to the task.');

/** Saves what an event reports, and only then the status that depends on it. */
async function saveProgress(
  history: IAgentHistoryService,
  taskId: string,
  runId: string,
  event: ProgressEvent
): Promise<void> {
  await history.noteProgress(taskId, runId);
  if (event.diffData) {
    await history.saveChangeSet(
      taskId,
      runId,
      JSON.stringify(event.diffData),
      event.diffData.filePath ? [event.diffData.filePath] : [],
      event.diffData.changeSetId
    );
  }

  if (event.stepName === 'Execute Tool' || event.stepName === 'Tool Result') {
    const match = event.message?.match(/tool\s+([a-zA-Z0-9_-]+)/i);
    await history.saveToolCall(taskId, runId, {
      id: event.toolCallId,
      toolName: match ? match[1] : event.stepName,
      result: event.stepName === 'Tool Result' ? (event.message ?? '') : undefined,
    });
  }

  const status = event.state && EVENT_STATUS[event.state];
  if (!status) return;
  const result = event.state && DEFAULT_RESULT[event.state];
  // A run has one result, so its message uses the ID of the run and a repeated event finds it.
  if (result) await history.saveRunResult(taskId, runId, event.message || result);
  await history.updateTaskStatus(
    taskId,
    status,
    status === 'failed' ? event.message : undefined,
    runId
  );
}

/** The page shows the newest ones. A longer list would make each opening of it slower. */
export const MAX_LISTED_TASKS = 50;

export interface IAgentHistoryService {
  reset(): void;
  getTaskWorkspaceId(taskId: string): Promise<string | null>;
  getChangeSetById(changeSetId: string): Promise<ChangeSetRecord | null>;
  /**
   * Changes a decision only if it still is what the caller expects, in one step. Returns false if
   * it is not, so of two requests at the same moment only one succeeds.
   */
  changeDecision(
    changeSetId: string,
    from: { status: ChangeSetStatus[]; decidedBy?: string },
    to: { status: ChangeSetStatus; decidedBy: string | null }
  ): Promise<boolean>;
  getTaskState(taskId: string): Promise<TaskState>;
  /** Saves the request once. It has no effect on a run that already has a result. */
  requestCancel(taskId: string, runId: string): Promise<void>;
  /** The runtime has reported something, so the run has started. */
  noteProgress(taskId: string, runId: string): Promise<void>;
  listWorkspaceTasks(workspaceId: string): Promise<AgentTaskSummary[]>;
  getTaskDetails(taskId: string): Promise<AgentTaskDetails | null>;
  createTask(
    workspaceId: string,
    prompt: string,
    ids?: NewTaskIds
  ): Promise<{ taskId: string; runId: string }>;
  /** Registers a further run of a task, which then becomes the one that sets its status. */
  startRun(taskId: string, runId: string, startedBy?: string): Promise<void>;
  addConversation(
    taskId: string,
    role: string,
    content: string,
    toolCalls?: any,
    id?: string
  ): Promise<void>;
  saveToolCall(taskId: string, runId: string, call: ToolCall): Promise<void>;
  saveRunResult(taskId: string, runId: string, message: string): Promise<void>;
  recordProgressEvent(taskId: string, runId: string, event: ProgressEvent): Promise<void>;
  saveChangeSet(
    taskId: string,
    runId: string,
    patch: string,
    changedFiles: string[],
    id?: string
  ): Promise<string>;
  /** Returns false if the status does not apply. The saved one is then newer, and it stays. */
  updateTaskStatus(
    taskId: string,
    status: string,
    error?: string,
    runId?: string
  ): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Supabase PostgreSQL Service
// ---------------------------------------------------------------------------

interface TaskRow {
  status: string;
  updated_at: string;
  agent_runs: Array<{
    id: string;
    status: string;
    started_at: string;
    completed_at: string | null;
    started_by: string | null;
    cancel_requested_at: string | null;
  }>;
  change_sets: Array<{
    id: string;
    run_id: string | null;
    status: string;
    decided_by: string | null;
    updated_at: string;
  }>;
}

export class SupabaseAgentHistoryService implements IAgentHistoryService {
  private fallback: InMemoryAgentHistoryService = inMemoryAgentHistoryService;

  constructor(
    private client: SupabaseClient,
    private env?: Env['Bindings']
  ) {}

  /** Memory may replace a missing table in development and tests only. */
  private tableMissing(err: unknown): boolean {
    return useMemoryForMissingTable(err, this.env);
  }

  /** A failed detail query must not look like a task without runs or changes. */
  private assertDetailAvailable(
    operation: string,
    error: Parameters<typeof assertQueryAvailable>[1]
  ): void {
    if (!this.tableMissing(error)) assertQueryAvailable(operation, error);
  }

  public reset(): void {
    this.fallback.reset();
  }

  public async getTaskWorkspaceId(taskId: string): Promise<string | null> {
    const { data: task, error } = await this.client
      .from('agent_tasks')
      .select('workspace_id')
      .eq('id', taskId)
      .maybeSingle();

    if (this.tableMissing(error)) {
      return this.fallback.getTaskWorkspaceId(taskId);
    }
    assertQueryAvailable('find agent task', error);
    if (!task) {
      return null;
    }
    return task.workspace_id ?? null;
  }

  public async getChangeSetById(changeSetId: string): Promise<ChangeSetRecord | null> {
    const { data: cs, error } = await this.client
      .from('change_sets')
      .select('*')
      .eq('id', changeSetId)
      .maybeSingle();

    if (this.tableMissing(error)) {
      return this.fallback.getChangeSetById(changeSetId);
    }
    assertQueryAvailable('find change set', error);
    if (!cs) {
      return null;
    }

    const workspaceId = await this.getTaskWorkspaceId(cs.task_id);
    if (!workspaceId) {
      return null;
    }

    let changedFiles: string[] = [];
    if (Array.isArray(cs.changed_files)) {
      changedFiles = cs.changed_files;
    } else if (typeof cs.changed_files === 'string') {
      try {
        changedFiles = JSON.parse(cs.changed_files);
      } catch {
        changedFiles = [];
      }
    }

    return {
      id: cs.id,
      taskId: cs.task_id,
      runId: cs.run_id ?? undefined,
      workspaceId,
      baseRevision: cs.base_revision || 'HEAD',
      status: cs.status || 'pending',
      decidedBy: cs.decided_by ?? undefined,
      patch: cs.patch || '',
      changedFiles,
    };
  }

  public async changeDecision(
    ...change: Parameters<IAgentHistoryService['changeDecision']>
  ): Promise<boolean> {
    const [changeSetId, from, to] = change;
    let query = this.client
      .from('change_sets')
      .update({
        status: to.status,
        decided_by: to.decidedBy,
        updated_at: new Date().toISOString(),
      })
      .eq('id', changeSetId)
      .in('status', from.status);
    if (from.decidedBy) query = query.eq('decided_by', from.decidedBy);
    const answer = await query.select('id');
    if (this.tableMissing(answer.error)) return this.fallback.changeDecision(...change);
    assertWritten('save review decision', answer);
    return Boolean(answer.data?.length);
  }

  public async getTaskState(taskId: string): Promise<TaskState> {
    const task = await this.readTask(taskId);
    return task === 'use-memory' ? this.fallback.getTaskState(taskId) : task;
  }

  public async requestCancel(taskId: string, runId: string): Promise<void> {
    const now = new Date().toISOString();
    const answer = await this.client
      .from('agent_runs')
      .update({ cancel_requested_at: now, updated_at: now })
      .eq('id', runId)
      .eq('task_id', taskId)
      .is('completed_at', null)
      .is('cancel_requested_at', null);
    if (this.tableMissing(answer.error)) return this.fallback.requestCancel(taskId, runId);
    assertWritten('save cancellation request', answer);
  }

  public async noteProgress(taskId: string, runId: string): Promise<void> {
    const answer = await this.client
      .from('agent_runs')
      .update({ status: 'running', updated_at: new Date().toISOString() })
      .eq('id', runId)
      .eq('task_id', taskId)
      .eq('status', 'created')
      .is('completed_at', null);
    if (this.tableMissing(answer.error)) return this.fallback.noteProgress(taskId, runId);
    assertWritten('save start of agent run', answer);
  }

  public async listWorkspaceTasks(workspaceId: string): Promise<AgentTaskSummary[]> {
    const { data: tasks, error } = await this.client
      .from('agent_tasks')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(MAX_LISTED_TASKS);

    if (this.tableMissing(error)) {
      return this.fallback.listWorkspaceTasks(workspaceId);
    }
    assertQueryAvailable('list agent tasks', error);
    if (!tasks || tasks.length === 0) return [];

    const taskIds = tasks.map((t: any) => t.id);
    const { data: runs, error: runsErr } = await this.client
      .from('agent_runs')
      .select('id, task_id, started_at, completed_at, cancel_requested_at')
      .in('task_id', taskIds)
      .order('started_at', { ascending: false });
    this.assertDetailAvailable('list agent runs', runsErr);
    const { data: changeSets, error: changesErr } = await this.client
      .from('change_sets')
      .select('id, task_id, changed_files')
      .in('task_id', taskIds);
    this.assertDetailAvailable('list change sets', changesErr);

    return tasks.map((t: any) => {
      const taskRuns = (runs || []).filter((r: any) => r.task_id === t.id);
      const taskChanges = (changeSets || []).filter((cs: any) => cs.task_id === t.id);
      const allFiles = taskChanges.flatMap((cs: any) => {
        if (Array.isArray(cs.changed_files)) return cs.changed_files;
        if (typeof cs.changed_files === 'string') {
          try {
            return JSON.parse(cs.changed_files);
          } catch {
            return [];
          }
        }
        return [];
      });

      return {
        id: t.id,
        workspaceId: t.workspace_id,
        prompt: t.prompt,
        status: t.status,
        cancelling: Boolean(taskRuns[0]?.cancel_requested_at && !taskRuns[0].completed_at),
        createdAt: t.created_at,
        runCount: taskRuns.length,
        // The patches can be large, and this list only needs to know that there is one.
        hasDiff: taskChanges.length > 0,
        changedFiles: allFiles.length > 0 ? Array.from(new Set(allFiles)) : undefined,
      };
    });
  }

  public async getTaskDetails(taskId: string): Promise<AgentTaskDetails | null> {
    const { data: task, error: tErr } = await this.client
      .from('agent_tasks')
      .select('*')
      .eq('id', taskId)
      .maybeSingle();

    if (this.tableMissing(tErr)) return this.fallback.getTaskDetails(taskId);
    assertQueryAvailable('read agent task', tErr);
    if (!task) return null;

    const { data: runs, error: runsErr } = await this.client
      .from('agent_runs')
      .select('*')
      .eq('task_id', taskId)
      .order('started_at');
    this.assertDetailAvailable('list agent runs', runsErr);
    const runIds = (runs || []).map((r: any) => r.id);
    const { data: toolCalls, error: toolsErr } = runIds.length
      ? await this.client.from('tool_calls').select('*').in('run_id', runIds).order('started_at')
      : { data: [], error: null };
    this.assertDetailAvailable('list tool calls', toolsErr);
    const { data: convos, error: convosErr } = await this.client
      .from('ai_conversations')
      .select('*')
      .eq('task_id', taskId)
      .order('created_at');
    this.assertDetailAvailable('list agent conversations', convosErr);
    const { data: changeSets, error: changesErr } = await this.client
      .from('change_sets')
      .select('*')
      .eq('task_id', taskId)
      .order('created_at', { ascending: false });
    this.assertDetailAvailable('list change sets', changesErr);

    const changes = (changeSets || []).map((cs: any): SavedChange => {
      let changedFiles = cs.changed_files;
      if (typeof changedFiles === 'string') {
        try {
          changedFiles = JSON.parse(changedFiles);
        } catch {
          changedFiles = [];
        }
      }
      return {
        id: cs.id,
        runId: cs.run_id ?? undefined,
        patch: cs.patch,
        changedFiles: Array.isArray(changedFiles) ? changedFiles : [],
        status: cs.status,
        decidedBy: cs.decided_by ?? undefined,
        diffData: parseProposal(cs.patch),
      };
    });
    const latestCS = changes[0] ?? null;
    const allFiles = changes.flatMap((change) => change.changedFiles);
    const newestRun = runs?.at(-1);

    return {
      id: task.id,
      workspaceId: task.workspace_id,
      prompt: task.prompt,
      status: task.status,
      cancelling: Boolean(newestRun?.cancel_requested_at && !newestRun.completed_at),
      createdAt: task.created_at,
      runCount: (runs || []).length,
      hasDiff: Boolean(latestCS && (latestCS.patch || latestCS.changedFiles.length)),
      changedFiles: allFiles.length > 0 ? Array.from(new Set(allFiles)) : undefined,
      runs: (runs || []).map((r: any) => ({
        id: r.id,
        taskId: r.task_id,
        status: r.status,
        startedAt: r.started_at,
        completedAt: r.completed_at,
        errorMessage: r.error_message,
        startedBy: r.started_by ?? undefined,
        cancelRequestedAt: r.cancel_requested_at ?? undefined,
      })),
      toolCalls: (toolCalls || []).map((tc: any) => ({
        id: tc.id,
        runId: tc.run_id,
        toolName: tc.tool_name,
        arguments: tc.arguments,
        result: tc.result,
        error: tc.error,
        startedAt: tc.started_at,
        completedAt: tc.completed_at,
      })),
      conversations: (convos || []).map((c: any) => ({
        role: c.role,
        content: c.content,
        tool_calls: c.tool_calls,
      })),
      changeSet: latestCS,
      changeSets: changes.reverse(),
    };
  }

  /**
   * Saves a row under an ID that a repeated request uses again. If the ID is taken, this succeeds
   * only if the saved row is the same one, so a retry never adds a second row.
   */
  private async insertOnce(
    operation: string,
    table: string,
    row: Record<string, unknown> & { id: string },
    identity: string[]
  ): Promise<'created' | 'found' | 'use-memory'> {
    const answer = await this.client.from(table).insert(row);
    if (this.tableMissing(answer.error)) return 'use-memory';
    if (answer.error?.code !== '23505') {
      assertWritten(operation, answer);
      return 'created';
    }
    const { data, error } = await this.client
      .from(table)
      .select(identity.join(', '))
      .eq('id', row.id)
      .maybeSingle();
    assertQueryAvailable(operation, error);
    const saved = data as Record<string, unknown> | null;
    if (!saved || identity.some((column) => saved[column] !== row[column]))
      throw new WriteError('conflict');
    return 'found';
  }

  /** One query, so its status, runs and changes belong to the same moment. */
  private async readTask(
    taskId: string
  ): Promise<(TaskState & { version: string }) | 'use-memory'> {
    const { data, error } = await this.client
      .from('agent_tasks')
      .select(
        'status, updated_at, ' +
          'agent_runs(id, status, started_at, completed_at, started_by, cancel_requested_at), ' +
          'change_sets(id, run_id, status, decided_by, updated_at)'
      )
      .eq('id', taskId)
      .maybeSingle<TaskRow>();
    if (this.tableMissing(error)) return 'use-memory';
    assertQueryAvailable('read agent task', error);
    if (!data) throw new WriteError('conflict', 'The agent task no longer exists.');
    const runs = [...data.agent_runs].sort(
      (a, b) => Date.parse(b.started_at) - Date.parse(a.started_at)
    );
    return {
      status: data.status,
      version: data.updated_at,
      runs: runs.map((run) => ({
        id: run.id,
        status: run.status,
        completedAt: run.completed_at,
        startedBy: run.started_by,
        cancelRequestedAt: run.cancel_requested_at,
      })),
      changes: data.change_sets.map((change) => ({
        id: change.id,
        runId: change.run_id,
        status: change.status,
        decidedBy: change.decided_by,
        updatedAt: change.updated_at,
      })),
    };
  }

  /** Without this, a member could attach records to a run of a task they cannot open. */
  private async requireRun(taskId: string, runId: string): Promise<void> {
    const task = await this.readTask(taskId);
    if (task !== 'use-memory' && !task.runs.some((run) => run.id === runId)) throw unknownRun();
  }

  public async createTask(
    workspaceId: string,
    prompt: string,
    ids: NewTaskIds = {}
  ): Promise<{ taskId: string; runId: string }> {
    const taskId = ids.taskId ?? generateUUID();
    const runId = ids.runId ?? generateUUID();
    const now = new Date().toISOString();
    const row = {
      id: taskId,
      workspace_id: workspaceId,
      prompt,
      status: 'planning',
      created_at: now,
      updated_at: now,
    };

    // An earlier request may already have reported a task that is found, so that one is kept.
    let discard = false;
    try {
      const task = await this.insertOnce('create agent task', 'agent_tasks', row, [
        'workspace_id',
        'prompt',
      ]).catch((err) => {
        discard = err instanceof WriteError && err.outcome === 'unknown';
        throw err;
      });
      if (task === 'use-memory') return this.fallback.createTask(workspaceId, prompt, ids);
      discard = task === 'created';
      if (task === 'found') await this.keepTask(taskId);
      const run = this.newRun(taskId, runId, now, ids.startedBy);
      await this.insertOnce('start agent run', 'agent_runs', run, ['task_id']);
      await this.addConversation(taskId, 'user', prompt, undefined, taskId);
    } catch (err) {
      if (discard) await this.discardTask(taskId, now);
      throw err;
    }
    return { taskId, runId };
  }

  private newRun(taskId: string, runId: string, now: string, startedBy?: string) {
    return {
      id: runId,
      task_id: taskId,
      status: 'created',
      started_by: startedBy ?? null,
      started_at: now,
      created_at: now,
      updated_at: now,
    };
  }

  /** Changes the version of a task, so a slower request that created it does not remove it. */
  private async keepTask(taskId: string): Promise<void> {
    const answer = await this.client
      .from('agent_tasks')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', taskId)
      .select('id');
    assertWritten('repeat agent task', answer);
    if (!answer.data?.length) throw new WriteError('not_saved');
  }

  /** Removes a task that was only partly created, unless another request uses it by now. */
  private async discardTask(taskId: string, version: string): Promise<void> {
    const { error } = await this.client
      .from('agent_tasks')
      .delete()
      .eq('id', taskId)
      .eq('updated_at', version);
    if (!error) return;
    console.error('[database] A partly created task was not removed', { code: error.code });
    throw new WriteError(
      'partial',
      'The task could not be saved completely, and a part of it may remain.'
    );
  }

  public async startRun(taskId: string, runId: string, startedBy?: string): Promise<void> {
    const run = await this.insertOnce(
      'start agent run',
      'agent_runs',
      this.newRun(taskId, runId, new Date().toISOString(), startedBy),
      ['task_id']
    );
    if (run === 'use-memory') return this.fallback.startRun(taskId, runId, startedBy);
    const task = await this.readTask(taskId);
    if (task !== 'use-memory') {
      const older = task.runs.slice(task.runs.findIndex((entry) => entry.id === runId) + 1);
      // Its result was never saved, so this says that it is over and not how it went. A run that
      // is being cancelled may still be active, so it keeps waiting for the runtime. The run of
      // another person is theirs to end.
      const open = older.filter(
        (entry) => !entry.completedAt && !isCancelling(entry) && !startedByAnother(entry, startedBy)
      );
      if (open.length) await this.endRuns(open, 'ended');
      // A repeated request must not reset the status that this run has reached by now.
      if (run === 'found' && !RUN_RESULT[task.status]) return;
    }
    await this.updateTaskStatus(taskId, 'planning', undefined, runId);
  }

  public async addConversation(
    taskId: string,
    role: string,
    content: string,
    toolCalls?: any,
    id: string = generateUUID()
  ): Promise<void> {
    const now = new Date().toISOString();
    const row = {
      id,
      task_id: taskId,
      role,
      content,
      tool_calls: toolCalls || null,
      created_at: now,
      updated_at: now,
    };
    const message = await this.insertOnce('save agent message', 'ai_conversations', row, [
      'task_id',
      'role',
      'content',
    ]);
    if (message === 'use-memory')
      await this.fallback.addConversation(taskId, role, content, toolCalls, id);
  }

  public async saveRunResult(taskId: string, runId: string, message: string): Promise<void> {
    await this.requireRun(taskId, runId);
    await this.addConversation(taskId, 'assistant', message, undefined, runId);
  }

  public async saveToolCall(taskId: string, runId: string, call: ToolCall): Promise<void> {
    await this.requireRun(taskId, runId);
    const now = new Date().toISOString();
    const result = call.result ?? null;
    const outcome = { result, completed_at: result === null ? null : now, updated_at: now };

    if (call.id && result !== null) {
      const answer = await this.client
        .from('tool_calls')
        .update(outcome)
        .eq('id', call.id)
        .eq('run_id', runId)
        .is('completed_at', null)
        .select('id');
      if (!this.tableMissing(answer.error)) assertWritten('save tool result', answer);
      if (answer.data?.length) return;
      // The result is already there, or the start was never saved.
    }

    const row = {
      id: call.id ?? generateUUID(),
      run_id: runId,
      tool_name: call.toolName,
      arguments: {},
      started_at: now,
      created_at: now,
      ...outcome,
    };
    const saved = await this.insertOnce('save tool call', 'tool_calls', row, [
      'run_id',
      'tool_name',
      ...(result === null ? [] : ['result']),
    ]);
    if (saved === 'use-memory') await this.fallback.saveToolCall(taskId, runId, call);
  }

  public async recordProgressEvent(
    taskId: string,
    runId: string,
    event: ProgressEvent
  ): Promise<void> {
    await saveProgress(this, taskId, runId, event);
  }

  public async saveChangeSet(
    taskId: string,
    runId: string,
    patch: string,
    changedFiles: string[],
    id: string = generateUUID()
  ): Promise<string> {
    await this.requireRun(taskId, runId);
    const now = new Date().toISOString();
    const row = {
      id,
      task_id: taskId,
      run_id: runId,
      base_revision: baseRevisionOf(patch),
      status: 'pending',
      patch,
      changed_files: changedFiles,
      created_at: now,
      updated_at: now,
    };
    const saved = await this.insertOnce('save proposed change', 'change_sets', row, [
      'task_id',
      'run_id',
      'patch',
    ]);
    if (saved === 'use-memory')
      return this.fallback.saveChangeSet(taskId, runId, patch, changedFiles, id);
    return id;
  }

  public async updateTaskStatus(
    taskId: string,
    status: string,
    error?: string,
    runId?: string
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const task = await this.readTask(taskId);
      if (task === 'use-memory')
        return this.fallback.updateTaskStatus(taskId, status, error, runId);
      const run = runId ? task.runs.find((entry) => entry.id === runId) : task.runs[0];
      if (runId && !run) throw unknownRun();

      if (stillApplies(task, status, run)) return false;
      // The run ends first. If only the task is missing then, a repeated request completes it.
      if (run && !run.completedAt && RUN_RESULT[status]) {
        await this.endRuns([run], RUN_RESULT[status], error);
        // Another result may have been first. Only the saved one counts.
        continue;
      }
      if (!statusApplies(task, status, runId)) return false;
      const next = statusFor(task, status);
      if (task.status === next) return true;

      const answer = await this.client
        .from('agent_tasks')
        .update({ status: next, updated_at: new Date().toISOString() })
        .eq('id', taskId)
        // The database changes this value with every update. If it differs, look again.
        .eq('updated_at', task.version)
        .select('id');
      assertWritten('save task status', answer);
      if (answer.data?.length) return true;
    }
    throw new WriteError('not_saved');
  }

  private async endRuns(runs: Array<{ id: string }>, status: string, error?: string) {
    const now = new Date().toISOString();
    const answer = await this.client
      .from('agent_runs')
      .update({
        status,
        completed_at: now,
        error_message: error ?? null,
        updated_at: now,
      })
      .in(
        'id',
        runs.map((run) => run.id)
      )
      .is('completed_at', null);
    assertWritten('end agent run', answer);
  }
}

// ---------------------------------------------------------------------------
// In-Memory Fallback Service
// ---------------------------------------------------------------------------

export class InMemoryAgentHistoryService implements IAgentHistoryService {
  private tasks = new Map<string, any>();
  private runs = new Map<string, any>();
  private toolCalls = new Map<string, any>();
  private changeSets = new Map<string, any>();
  private conversations = new Map<string, any[]>();

  public reset(): void {
    this.tasks.clear();
    this.runs.clear();
    this.toolCalls.clear();
    this.changeSets.clear();
    this.conversations.clear();
  }

  public async getTaskWorkspaceId(taskId: string): Promise<string | null> {
    const task = this.tasks.get(taskId);
    return task ? task.workspaceId : null;
  }

  public async getChangeSetById(changeSetId: string): Promise<ChangeSetRecord | null> {
    const cs = this.changeSets.get(changeSetId);
    if (!cs) {
      return null;
    }
    const task = this.tasks.get(cs.taskId);
    if (!task) {
      return null;
    }
    return {
      id: cs.id,
      taskId: cs.taskId,
      runId: cs.runId,
      workspaceId: task.workspaceId,
      baseRevision: cs.baseRevision || 'HEAD',
      status: cs.status || 'pending',
      decidedBy: cs.decidedBy ?? undefined,
      patch: cs.patch || '',
      changedFiles: Array.isArray(cs.changedFiles) ? cs.changedFiles : [],
    };
  }

  public async changeDecision(
    ...[changeSetId, from, to]: Parameters<IAgentHistoryService['changeDecision']>
  ): Promise<boolean> {
    const cs = this.changeSets.get(changeSetId);
    if (!cs || !from.status.includes(cs.status)) return false;
    if (from.decidedBy && cs.decidedBy !== from.decidedBy) return false;
    Object.assign(cs, to, { updatedAt: new Date().toISOString() });
    return true;
  }

  public async getTaskState(taskId: string): Promise<TaskState> {
    return this.readTask(taskId);
  }

  public async requestCancel(taskId: string, runId: string): Promise<void> {
    this.requireRun(taskId, runId);
    const run = this.runs.get(runId);
    if (!run.completedAt) run.cancelRequestedAt ??= new Date().toISOString();
  }

  public async noteProgress(taskId: string, runId: string): Promise<void> {
    this.requireRun(taskId, runId);
    const run = this.runs.get(runId);
    if (run.status === 'created') run.status = 'running';
  }

  public async listWorkspaceTasks(workspaceId: string): Promise<AgentTaskSummary[]> {
    const list = Array.from(this.tasks.values())
      .filter((t) => t.workspaceId === workspaceId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return list.map((t) => {
      const runs = Array.from(this.runs.values()).filter((r) => r.taskId === t.id);
      const changes = Array.from(this.changeSets.values()).filter((cs) => cs.taskId === t.id);
      const changedFiles = Array.from(new Set(changes.flatMap((cs) => cs.changedFiles || [])));

      return {
        id: t.id,
        workspaceId: t.workspaceId,
        prompt: t.prompt,
        status: t.status,
        cancelling: isCancelling(runs.at(-1)),
        createdAt: t.createdAt,
        runCount: runs.length,
        hasDiff: changes.some((cs) => Boolean(cs.patch || cs.changedFiles?.length)),
        changedFiles: changedFiles.length ? changedFiles : undefined,
      };
    });
  }

  public async getTaskDetails(taskId: string): Promise<AgentTaskDetails | null> {
    const task = this.tasks.get(taskId);
    if (!task) return null;

    const runs = Array.from(this.runs.values())
      .filter((r) => r.taskId === taskId)
      .sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());

    const runIds = new Set(runs.map((r) => r.id));
    const toolCalls = Array.from(this.toolCalls.values())
      .filter((tc) => runIds.has(tc.runId))
      .sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());

    const convos = (this.conversations.get(taskId) || []).slice();
    const changes = Array.from(this.changeSets.values())
      .filter((cs) => cs.taskId === taskId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const saved = changes.map((cs): SavedChange => ({
      id: cs.id,
      runId: cs.runId,
      patch: cs.patch,
      changedFiles: cs.changedFiles,
      status: cs.status,
      decidedBy: cs.decidedBy ?? undefined,
      diffData: parseProposal(cs.patch),
    }));
    const latestCS = saved[0] ?? null;
    const allFiles = Array.from(new Set(changes.flatMap((cs) => cs.changedFiles || [])));

    return {
      id: task.id,
      workspaceId: task.workspaceId,
      prompt: task.prompt,
      status: task.status,
      cancelling: isCancelling(runs.at(-1)),
      createdAt: task.createdAt,
      runCount: runs.length,
      hasDiff: Boolean(latestCS && (latestCS.patch || latestCS.changedFiles?.length)),
      changedFiles: allFiles.length ? allFiles : undefined,
      runs,
      toolCalls,
      conversations: convos,
      changeSet: latestCS,
      changeSets: saved.reverse(),
    };
  }

  private readTask(taskId: string): TaskState {
    const task = this.tasks.get(taskId);
    if (!task) throw new WriteError('conflict', 'The agent task no longer exists.');
    return {
      status: task.status,
      runs: Array.from(this.runs.values())
        .filter((run) => run.taskId === taskId)
        .reverse(),
      changes: Array.from(this.changeSets.values()).filter((cs) => cs.taskId === taskId),
    };
  }

  private requireRun(taskId: string, runId: string): void {
    if (this.runs.get(runId)?.taskId !== taskId) throw unknownRun();
  }

  public async createTask(
    workspaceId: string,
    prompt: string,
    ids: NewTaskIds = {}
  ): Promise<{ taskId: string; runId: string }> {
    const taskId = ids.taskId ?? generateUUID();
    const runId = ids.runId ?? generateUUID();
    const now = getMonotonicIsoString();

    const saved = this.tasks.get(taskId);
    if (saved && (saved.workspaceId !== workspaceId || saved.prompt !== prompt))
      throw new WriteError('conflict');
    if (saved) this.requireRun(taskId, runId);
    if (saved) return { taskId, runId };

    this.tasks.set(taskId, {
      id: taskId,
      workspaceId,
      prompt,
      status: 'planning',
      createdAt: now,
      updatedAt: now,
    });
    this.addRun(taskId, runId, now, ids.startedBy);

    await this.addConversation(taskId, 'user', prompt, undefined, taskId);

    return { taskId, runId };
  }

  private addRun(taskId: string, runId: string, now: string, startedBy?: string): void {
    this.runs.set(runId, {
      id: runId,
      taskId,
      status: 'created',
      startedBy,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  public async startRun(taskId: string, runId: string, startedBy?: string): Promise<void> {
    if (this.runs.has(runId)) return this.requireRun(taskId, runId);
    const now = getMonotonicIsoString();
    for (const run of this.readTask(taskId).runs)
      if (!run.completedAt && !isCancelling(run) && !startedByAnother(run, startedBy))
        this.endRun(run.id, 'ended');
    this.addRun(taskId, runId, now, startedBy);
    await this.updateTaskStatus(taskId, 'planning', undefined, runId);
  }

  public async addConversation(
    taskId: string,
    role: string,
    content: string,
    toolCalls?: any,
    id: string = generateUUID()
  ): Promise<void> {
    const now = getMonotonicIsoString();
    const convList = this.conversations.get(taskId) || [];
    const saved = convList.find((entry) => entry.id === id);
    if (saved && (saved.role !== role || saved.content !== content))
      throw new WriteError('conflict');
    if (saved) return;
    convList.push({
      id,
      taskId,
      role,
      content,
      tool_calls: toolCalls,
      createdAt: now,
      updatedAt: now,
    });
    this.conversations.set(taskId, convList);
  }

  public async saveRunResult(taskId: string, runId: string, message: string): Promise<void> {
    this.requireRun(taskId, runId);
    await this.addConversation(taskId, 'assistant', message, undefined, runId);
  }

  public async saveToolCall(taskId: string, runId: string, call: ToolCall): Promise<void> {
    this.requireRun(taskId, runId);
    const now = new Date().toISOString();
    const id = call.id ?? generateUUID();
    const saved = this.toolCalls.get(id);
    if (saved && (saved.runId !== runId || saved.toolName !== call.toolName))
      throw new WriteError('conflict');
    if (saved?.completedAt || (saved && call.result === undefined)) return;
    this.toolCalls.set(id, {
      id,
      runId,
      toolName: call.toolName,
      arguments: {},
      startedAt: now,
      createdAt: now,
      ...saved,
      result: call.result,
      completedAt: call.result === undefined ? undefined : now,
      updatedAt: now,
    });
  }

  public async recordProgressEvent(
    taskId: string,
    runId: string,
    event: ProgressEvent
  ): Promise<void> {
    await saveProgress(this, taskId, runId, event);
  }

  public async saveChangeSet(
    taskId: string,
    runId: string,
    patch: string,
    changedFiles: string[],
    id: string = generateUUID()
  ): Promise<string> {
    this.requireRun(taskId, runId);
    const saved = this.changeSets.get(id);
    if (saved && (saved.runId !== runId || saved.patch !== patch)) throw new WriteError('conflict');
    if (saved) return id;
    const now = new Date().toISOString();
    this.changeSets.set(id, {
      id,
      taskId,
      runId,
      baseRevision: baseRevisionOf(patch),
      status: 'pending',
      patch,
      changedFiles,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  }

  public async updateTaskStatus(
    taskId: string,
    status: string,
    error?: string,
    runId?: string
  ): Promise<boolean> {
    if (runId) this.requireRun(taskId, runId);
    const task = this.readTask(taskId);
    const run = runId ? task.runs.find((entry) => entry.id === runId) : task.runs[0];
    if (stillApplies(task, status, run)) return false;
    if (run && !run.completedAt && RUN_RESULT[status])
      this.endRun(run.id, RUN_RESULT[status], error);
    if (!statusApplies(task, status, runId)) return false;
    Object.assign(this.tasks.get(taskId), {
      status: statusFor(task, status),
      updatedAt: new Date().toISOString(),
    });
    return true;
  }

  private endRun(runId: string, status: string, error?: string): void {
    const run = this.runs.get(runId);
    const now = new Date().toISOString();
    Object.assign(run, { status, completedAt: now, errorMessage: error, updatedAt: now });
  }
}

// ---------------------------------------------------------------------------
// Singleton & Factory resolution
// ---------------------------------------------------------------------------

export const inMemoryAgentHistoryService = new InMemoryAgentHistoryService();
export const agentHistoryService = inMemoryAgentHistoryService;

let cachedClient: SupabaseClient | null = null;
let cachedKey = '';

export function getAgentHistoryService(env?: Env['Bindings']): IAgentHistoryService {
  const supabaseUrl =
    env?.SUPABASE_URL || (typeof process !== 'undefined' ? process.env?.SUPABASE_URL : undefined);
  const serviceRoleKey =
    (env as any)?.SUPABASE_SERVICE_ROLE_KEY ||
    (typeof process !== 'undefined' ? process.env?.SUPABASE_SERVICE_ROLE_KEY : undefined);

  if (supabaseUrl && serviceRoleKey) {
    const keyPair = `${supabaseUrl}::${serviceRoleKey}`;
    if (!cachedClient || cachedKey !== keyPair) {
      cachedClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: databaseFetch },
      });
      cachedKey = keyPair;
    }
    return new SupabaseAgentHistoryService(cachedClient, env);
  }

  requireMemoryAllowed(env);
  return inMemoryAgentHistoryService;
}
