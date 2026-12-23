import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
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
  createdAt: string;
  runCount: number;
  hasDiff: boolean;
  changedFiles?: string[];
}

export interface AgentTaskDetails extends AgentTaskSummary {
  runs: any[];
  toolCalls: any[];
  conversations: Array<{ role: string; content: string; tool_calls?: any }>;
  changeSet?: {
    id: string;
    patch: string;
    changedFiles: string[];
    status: string;
    diffData?: any;
  } | null;
}

export interface ChangeSetRecord {
  id: string;
  taskId: string;
  runId?: string;
  workspaceId: string;
  baseRevision: string;
  status: string;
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
] as const;

export type ChangeSetStatus = 'pending' | 'accepted' | 'rejected' | 'stale' | 'conflicted';
const UNDECIDED: ChangeSetStatus[] = ['pending', 'stale', 'conflicted', 'rejected'];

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
}

/** Task statuses that end a run, and what they say about it. */
const RUN_RESULT: Record<string, 'completed' | 'failed'> = {
  completed: 'completed',
  accepted: 'completed',
  rejected: 'failed',
  failed: 'failed',
};

/** The database has no status for a cancelled task, so it counts as failed, with its message. */
const EVENT_STATUS: Record<string, string> = {
  PLANNING: 'planning',
  EXECUTING: 'executing',
  REPAIRING: 'needs_fix',
  AWAITING_APPROVAL: 'awaiting_review',
  SUCCESS: 'completed',
  FAILED: 'failed',
  CANCELLED: 'failed',
};

const DEFAULT_RESULT: Record<string, string> = {
  SUCCESS: 'Task completed successfully.',
  FAILED: 'Task failed.',
  CANCELLED: 'Task cancelled.',
};

interface TaskState {
  status: string;
  /** Newest first. */
  runs: Array<{ id: string; status: string; completedAt?: string | null }>;
  hasPendingChange: boolean;
}

/**
 * Decides whether a status may replace the saved one. Only the newest run speaks for its task,
 * and only until it has ended, so a delayed request cannot bring back an older status.
 */
function statusApplies(task: TaskState, status: string, runId?: string): boolean {
  const newest = task.runs[0];
  if (runId && newest?.id !== runId) return false;
  // Asking for a review of a change that was not saved would be misleading.
  if (!newest?.completedAt) return status !== 'awaiting_review' || task.hasPendingChange;
  const isReview = (value: string) => value === 'accepted' || value === 'rejected';
  // Repeating the result of the run is allowed, in case its status was not saved the first time.
  return isReview(status) || (!isReview(task.status) && RUN_RESULT[status] === newest.status);
}

const unknownRun = () => new WriteError('conflict', 'This run does not belong to the task.');

/** Saves what an event reports, and only then the status that depends on it. */
async function saveProgress(
  history: IAgentHistoryService,
  taskId: string,
  runId: string,
  event: ProgressEvent
): Promise<void> {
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

export interface IAgentHistoryService {
  reset(): void;
  getTaskWorkspaceId(taskId: string): Promise<string | null>;
  getChangeSetById(changeSetId: string): Promise<ChangeSetRecord | null>;
  /** An accepted change is final. Every other decision can still change. */
  updateChangeSetStatus(changeSetId: string, status: ChangeSetStatus): Promise<void>;
  listWorkspaceTasks(workspaceId: string): Promise<AgentTaskSummary[]>;
  getTaskDetails(taskId: string): Promise<AgentTaskDetails | null>;
  createTask(
    workspaceId: string,
    prompt: string,
    ids?: NewTaskIds
  ): Promise<{ taskId: string; runId: string }>;
  /** Registers a further run of a task, which then becomes the one that sets its status. */
  startRun(taskId: string, runId: string): Promise<void>;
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
      patch: cs.patch || '',
      changedFiles,
    };
  }

  public async updateChangeSetStatus(changeSetId: string, status: ChangeSetStatus): Promise<void> {
    const answer = await this.client
      .from('change_sets')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', changeSetId)
      .in('status', status === 'accepted' ? [...UNDECIDED, status] : UNDECIDED)
      .select('id');

    if (this.tableMissing(answer.error)) {
      return this.fallback.updateChangeSetStatus(changeSetId, status);
    }
    assertWritten('save review decision', answer);
    if (!answer.data?.length)
      throw new WriteError('conflict', 'This change was already accepted, or no longer exists.');
  }

  public async listWorkspaceTasks(workspaceId: string): Promise<AgentTaskSummary[]> {
    const { data: tasks, error } = await this.client
      .from('agent_tasks')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false });

    if (this.tableMissing(error)) {
      return this.fallback.listWorkspaceTasks(workspaceId);
    }
    assertQueryAvailable('list agent tasks', error);
    if (!tasks || tasks.length === 0) return [];

    const taskIds = tasks.map((t: any) => t.id);
    const { data: runs, error: runsErr } = await this.client
      .from('agent_runs')
      .select('id, task_id')
      .in('task_id', taskIds);
    this.assertDetailAvailable('list agent runs', runsErr);
    const { data: changeSets, error: changesErr } = await this.client
      .from('change_sets')
      .select('id, task_id, patch, changed_files')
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
        createdAt: t.created_at,
        runCount: taskRuns.length,
        hasDiff:
          taskChanges.length > 0 &&
          taskChanges.some((cs: any) => Boolean(cs.patch || cs.changed_files?.length)),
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

    const latestCS = changeSets?.[0] || null;
    let parsedDiffData: any = undefined;
    if (latestCS?.patch) {
      try {
        parsedDiffData = JSON.parse(latestCS.patch);
      } catch {
        parsedDiffData = undefined;
      }
    }

    const allFiles = (changeSets || []).flatMap((cs: any) => {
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
      id: task.id,
      workspaceId: task.workspace_id,
      prompt: task.prompt,
      status: task.status,
      createdAt: task.created_at,
      runCount: (runs || []).length,
      hasDiff: Boolean(latestCS && (latestCS.patch || latestCS.changed_files?.length)),
      changedFiles: allFiles.length > 0 ? Array.from(new Set(allFiles)) : undefined,
      runs: (runs || []).map((r: any) => ({
        id: r.id,
        taskId: r.task_id,
        status: r.status,
        startedAt: r.started_at,
        completedAt: r.completed_at,
        errorMessage: r.error_message,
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
      changeSet: latestCS
        ? {
            id: latestCS.id,
            patch: latestCS.patch,
            changedFiles: Array.isArray(latestCS.changed_files)
              ? latestCS.changed_files
              : typeof latestCS.changed_files === 'string'
                ? JSON.parse(latestCS.changed_files)
                : [],
            status: latestCS.status,
            diffData: parsedDiffData,
          }
        : null,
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
        'status, updated_at, agent_runs(id, status, started_at, completed_at), change_sets(status)'
      )
      .eq('id', taskId)
      .maybeSingle();
    if (this.tableMissing(error)) return 'use-memory';
    assertQueryAvailable('read agent task', error);
    if (!data) throw new WriteError('conflict', 'The agent task no longer exists.');
    const runs = [...data.agent_runs].sort(
      (a, b) => Date.parse(b.started_at) - Date.parse(a.started_at)
    );
    return {
      status: data.status,
      version: data.updated_at,
      runs: runs.map((run) => ({ id: run.id, status: run.status, completedAt: run.completed_at })),
      hasPendingChange: data.change_sets.some((change) => change.status === 'pending'),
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
      await this.insertOnce('start agent run', 'agent_runs', this.newRun(taskId, runId, now), [
        'task_id',
      ]);
      await this.addConversation(taskId, 'user', prompt, undefined, taskId);
    } catch (err) {
      if (discard) await this.discardTask(taskId, now);
      throw err;
    }
    return { taskId, runId };
  }

  private newRun(taskId: string, runId: string, now: string) {
    return {
      id: runId,
      task_id: taskId,
      status: 'running',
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

  public async startRun(taskId: string, runId: string): Promise<void> {
    const run = await this.insertOnce(
      'start agent run',
      'agent_runs',
      this.newRun(taskId, runId, new Date().toISOString()),
      ['task_id']
    );
    if (run === 'use-memory') return this.fallback.startRun(taskId, runId);
    const task = await this.readTask(taskId);
    if (task !== 'use-memory') {
      const older = task.runs.slice(task.runs.findIndex((entry) => entry.id === runId) + 1);
      const open = older.filter((entry) => !entry.completedAt);
      // Its result was never saved, so this says that it is over and not how it went.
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
      base_revision: 'HEAD',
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
    for (let attempt = 0; attempt < 5; attempt++) {
      const task = await this.readTask(taskId);
      if (task === 'use-memory')
        return this.fallback.updateTaskStatus(taskId, status, error, runId);
      const run = runId ? task.runs.find((entry) => entry.id === runId) : task.runs[0];
      if (runId && !run) throw unknownRun();

      // The run ends first. If only the task is missing then, a repeated request completes it.
      if (run && !run.completedAt && RUN_RESULT[status])
        await this.endRuns([run], RUN_RESULT[status], error);
      if (!statusApplies(task, status, runId)) return false;
      if (task.status === status) return true;

      const answer = await this.client
        .from('agent_tasks')
        .update({ status, updated_at: new Date().toISOString() })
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
      patch: cs.patch || '',
      changedFiles: Array.isArray(cs.changedFiles) ? cs.changedFiles : [],
    };
  }

  public async updateChangeSetStatus(changeSetId: string, status: ChangeSetStatus): Promise<void> {
    const cs = this.changeSets.get(changeSetId);
    if (!cs || (cs.status === 'accepted' && status !== 'accepted'))
      throw new WriteError('conflict', 'This change was already accepted, or no longer exists.');
    cs.status = status;
    cs.updatedAt = new Date().toISOString();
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

    const latestCS = changes[0] || null;
    let parsedDiffData: any = undefined;
    if (latestCS?.patch) {
      try {
        parsedDiffData = JSON.parse(latestCS.patch);
      } catch {
        parsedDiffData = undefined;
      }
    }
    const allFiles = Array.from(new Set(changes.flatMap((cs) => cs.changedFiles || [])));

    return {
      id: task.id,
      workspaceId: task.workspaceId,
      prompt: task.prompt,
      status: task.status,
      createdAt: task.createdAt,
      runCount: runs.length,
      hasDiff: Boolean(latestCS && (latestCS.patch || latestCS.changedFiles?.length)),
      changedFiles: allFiles.length ? allFiles : undefined,
      runs,
      toolCalls,
      conversations: convos,
      changeSet: latestCS
        ? {
            id: latestCS.id,
            patch: latestCS.patch,
            changedFiles: latestCS.changedFiles,
            status: latestCS.status,
            diffData: parsedDiffData,
          }
        : null,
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
      hasPendingChange: Array.from(this.changeSets.values()).some(
        (cs) => cs.taskId === taskId && cs.status === 'pending'
      ),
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
    this.addRun(taskId, runId, now);

    await this.addConversation(taskId, 'user', prompt, undefined, taskId);

    return { taskId, runId };
  }

  private addRun(taskId: string, runId: string, now: string): void {
    this.runs.set(runId, {
      id: runId,
      taskId,
      status: 'running',
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }

  public async startRun(taskId: string, runId: string): Promise<void> {
    if (this.runs.has(runId)) return this.requireRun(taskId, runId);
    const now = getMonotonicIsoString();
    for (const run of this.readTask(taskId).runs)
      if (!run.completedAt) this.endRun(run.id, 'ended');
    this.addRun(taskId, runId, now);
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
      baseRevision: 'HEAD',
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
    const applies = statusApplies(task, status, runId);
    if (run && !run.completedAt && RUN_RESULT[status])
      this.endRun(run.id, RUN_RESULT[status], error);
    if (applies)
      Object.assign(this.tasks.get(taskId), { status, updatedAt: new Date().toISOString() });
    return applies;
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
