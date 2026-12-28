import type { AgentTaskProgressPayload } from '@co-vibe/protocol';
import type { CodeSnippetAttachment } from './AgentPanel.js';

export type DiffData = NonNullable<AgentTaskProgressPayload['diffData']>;
import type { ReviewOutcome } from '../changeset/reviewModel.js';
export type { ReviewOutcome } from '../changeset/reviewModel.js';
export type ReviewDecision = ReviewOutcome['status'];

export interface ActivityEvent extends AgentTaskProgressPayload {
  snippet?: CodeSnippetAttachment;
  source?: 'user' | 'client';
}

export interface ConversationEntry {
  role: string;
  content: string;
}

export interface AgentRunSummary {
  id: string;
  status?: string;
  startedAt?: string;
  completedAt?: string;
  errorMessage?: string;
  startedByYou?: boolean;
  cancelRequestedAt?: string;
}

export interface AgentToolCallRecord {
  id?: string;
  runId: string;
  toolName: string;
  result?: string;
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface AgentChangeSetRecord {
  id: string;
  patch?: string;
  changedFiles?: string[];
  status?: string;
  decidedByYou?: boolean;
  diffData?: DiffData;
}

export interface AgentTaskSummary {
  id: string;
  workspaceId?: string;
  prompt: string;
  status: string;
  /** A cancellation was requested, and nobody has confirmed that the run has stopped. */
  cancelling?: boolean;
  createdAt?: string;
  runCount?: number;
  hasDiff?: boolean;
  changedFiles?: string[];
}

export interface AgentTaskRecord extends AgentTaskSummary {
  runs?: AgentRunSummary[];
  toolCalls?: AgentToolCallRecord[];
  conversations?: ConversationEntry[];
  timelineEvents?: ActivityEvent[];
  changeSet?: AgentChangeSetRecord | null;
  changeSets?: AgentChangeSetRecord[];
  /** Proposals that the server does not have: not yet, or never because it refused them. */
  unsavedChanges?: Record<string, 'waiting' | 'local'>;
  reviewDecisions?: Record<string, ReviewDecision | ReviewOutcome>;
  serverTask?: boolean;
  savedConversationCount?: number;
  startedAt?: string;
  finishedAt?: string;
}

export function historyKey(userId?: string, workspaceId?: string | null) {
  return userId && workspaceId ? CACHE_PREFIX + JSON.stringify([userId, workspaceId]) : undefined;
}

export function readHistory(
  key: string | undefined,
  workspaceId?: string | null
): AgentTaskRecord[] {
  if (!key) return [];
  try {
    const records: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(records)
      ? records.filter(
          (record) =>
            record &&
            record.workspaceId === workspaceId &&
            typeof record.id === 'string' &&
            typeof record.prompt === 'string'
        )
      : [];
  } catch {
    return [];
  }
}

const CACHE_PREFIX = 'co_vibe_agent_tasks_v2_';
/**
 * The server keeps the whole history. This copy shares about 5 million characters with the emergency
 * copy of unsaved text, so it stays small. The newest task is always kept.
 */
const MAX_CACHED_CHARACTERS = 1_000_000;

export function writeHistory(key: string | undefined, records: AgentTaskRecord[]) {
  if (!key) return;
  const kept: string[] = [];
  let size = 0;
  for (const record of records) {
    const text = JSON.stringify(record);
    size += text.length;
    if (kept.length > 0 && size > MAX_CACHED_CHARACTERS) break;
    kept.push(text);
  }
  try {
    localStorage.setItem(key, `[${kept.join(',')}]`);
  } catch {
    // Browser storage is optional.
  }
}

/** Makes room for text that is saved nowhere else. */
export function dropCachedHistories() {
  for (const key of Object.keys(localStorage))
    if (key.startsWith(CACHE_PREFIX)) localStorage.removeItem(key);
}

/** The server calls an approval without a confirmed result `applying`. */
const reviewStatus = (saved?: string) => (saved === 'applying' ? 'unconfirmed' : saved);
const decisionStatus = (decision: ReviewDecision | ReviewOutcome) =>
  typeof decision === 'string' ? decision : decision.status;
const savedChanges = (task?: AgentTaskRecord | null) =>
  task?.changeSets ?? (task?.changeSet ? [task.changeSet] : []);

/** The saved state of a task. What only this browser knows is kept unless it contradicts that. */
export function withServerState(
  cached: AgentTaskRecord | undefined | null,
  saved: AgentTaskRecord
): AgentTaskRecord {
  const statuses = new Map(savedChanges(saved).map(({ id, status }) => [id, reviewStatus(status)]));
  const agrees = ([id, decision]: [string, ReviewDecision | ReviewOutcome]) => {
    const status = statuses.get(id);
    const local = decisionStatus(decision);
    // After these the proposal still waits for a decision, and their message says why.
    const failed = ['conflicted', 'apply_failed', 'unavailable'].includes(local);
    return !status || status === local || (status === 'pending' && failed);
  };
  return {
    ...cached,
    ...saved,
    serverTask: true,
    timelineEvents: cached?.timelineEvents,
    savedConversationCount: cached?.savedConversationCount,
    reviewDecisions: Object.fromEntries(
      Object.entries(cached?.reviewDecisions ?? {}).filter(agrees)
    ),
    unsavedChanges: Object.fromEntries(
      Object.entries(cached?.unsavedChanges ?? {}).filter(([id]) => !statuses.has(id))
    ),
  };
}

export function changesForTask(task?: AgentTaskRecord | null, events = task?.timelineEvents ?? []) {
  const changes = new Map<
    string,
    { id: string; files: string[]; status: string; diff?: DiffData; decidedByYou?: boolean }
  >();
  for (const event of events) {
    if (event.diffData) {
      const diff = event.diffData;
      changes.set(diff.changeSetId, {
        id: diff.changeSetId,
        files: diff.changedFiles?.length ? diff.changedFiles : [diff.filePath],
        status: 'pending',
        diff,
      });
    }
  }
  for (const cs of savedChanges(task)) {
    const diff = cs.diffData ?? changes.get(cs.id)?.diff;
    changes.set(cs.id, {
      id: cs.id,
      files: cs.changedFiles?.length ? cs.changedFiles : diff ? [diff.filePath] : [],
      status: reviewStatus(cs.status) || 'pending',
      diff,
      decidedByYou: cs.decidedByYou,
    });
  }
  return Array.from(changes.values()).map((change) => {
    const decision = task?.reviewDecisions?.[change.id];
    const outcome = typeof decision === 'object' ? decision : undefined;
    const local = decision && decisionStatus(decision);
    const terminalOnServer = change.status === 'accepted' || change.status === 'rejected';
    const status = terminalOnServer ? change.status : (local ?? change.status);
    return {
      ...change,
      status,
      outcome: outcome?.status === status ? outcome : undefined,
      unsaved: task?.unsavedChanges?.[change.id],
    };
  });
}

const UNFINISHED = ['created', 'planning', 'executing', 'validating', 'needs_fix'];

/** The newest run, if it has no saved result. Only the person who started it can stop it. */
export function openRun(task?: AgentTaskRecord | null) {
  const run = task?.serverTask ? task.runs?.at(-1) : undefined;
  return run && !run.completedAt && run.startedByYou !== false ? run : undefined;
}

/** Something about this task has no confirmed result, and asking the runtime can settle it. */
export function needsCheck(task?: AgentTaskRecord | null) {
  if (!task?.serverTask) return false;
  return (
    Boolean(openRun(task)) ||
    changesForTask(task).some(
      (change) =>
        change.unsaved === 'waiting' ||
        (change.status === 'unconfirmed' && change.decidedByYou !== false)
    )
  );
}

export function taskStatus(task?: AgentTaskRecord | null) {
  if (!task) return 'idle';
  if (task.cancelling) return 'cancelling';
  if (['failed', 'cancelled', 'interrupted'].includes(task.status)) return task.status;
  const changes = changesForTask(task);
  if (changes.some((change) => change.status === 'unconfirmed')) return 'unconfirmed';
  if (changes.some((change) => change.status === 'pending')) return 'awaiting_review';
  if (changes.some((change) => change.status === 'conflicted')) return 'conflicted';
  if (changes.some((change) => change.status === 'apply_failed')) return 'apply_failed';
  if (changes.some((change) => change.status === 'unavailable')) return 'unavailable';
  if (changes.some((change) => change.status === 'stale')) return 'stale';
  if (changes.length && changes.every((change) => change.status === 'accepted')) return 'accepted';
  if (changes.length && changes.every((change) => change.status === 'rejected')) return 'rejected';
  if (changes.length && changes.every((change) => ['accepted', 'rejected'].includes(change.status)))
    return 'reviewed';
  if (task.hasDiff && task.status === 'completed' && changes.length === 0)
    return 'changes_available';
  return task.status;
}

export function statusLabel(status: string) {
  const labels: Record<string, string> = {
    idle: 'Idle',
    created: 'Created',
    planning: 'Planning',
    executing: 'Running',
    running: 'Running',
    validating: 'Validating',
    needs_fix: 'Repairing',
    awaiting_review: 'Awaiting review',
    changes_available: 'Changes available',
    completed: 'Response complete',
    failed: 'Failed',
    interrupted: 'Interrupted',
    cancelling: 'Cancelling…',
    cancelled: 'Cancelled',
    ended: 'Ended without a saved result',
    unconfirmed: 'Result not confirmed',
    accepted: 'Changes accepted',
    rejected: 'Changes rejected',
    reviewed: 'Review resolved',
    pending: 'Pending',
    conflicted: 'Conflicted',
    stale: 'Stale',
    apply_failed: 'Review action failed',
    unavailable: 'Proposal unavailable',
  };
  return labels[status] || status.replace(/_/g, ' ');
}

export function mergeHistory(
  server: AgentTaskSummary[],
  local: AgentTaskRecord[]
): AgentTaskRecord[] {
  const localById = new Map(local.map((task) => [task.id, task]));
  const serverIds = new Set(server.map((task) => task.id));
  return [
    ...server.map((task) => {
      const cached = localById.get(task.id);
      // The server decides. Only this browser knows that it lost sight of an unfinished run.
      const lost =
        UNFINISHED.includes(task.status) &&
        ['failed', 'interrupted'].includes(cached?.status ?? '');
      return {
        ...task,
        status: lost ? 'interrupted' : task.status,
        runCount: Math.max(cached?.runCount || 0, task.runCount || 0),
        serverTask: true,
      };
    }),
    ...local.filter((task) => !serverIds.has(task.id)),
  ].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}
