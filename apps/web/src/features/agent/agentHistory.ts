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
  diffData?: DiffData;
}

export interface AgentTaskSummary {
  id: string;
  workspaceId?: string;
  prompt: string;
  status: string;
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
  reviewDecisions?: Record<string, ReviewDecision | ReviewOutcome>;
  serverTask?: boolean;
  savedConversationCount?: number;
  startedAt?: string;
  finishedAt?: string;
}

export function historyKey(userId?: string, workspaceId?: string | null) {
  return userId && workspaceId
    ? 'co_vibe_agent_tasks_v2_' + JSON.stringify([userId, workspaceId])
    : undefined;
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

export function writeHistory(key: string | undefined, records: AgentTaskRecord[]) {
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(records));
  } catch {
    // Browser storage is optional.
  }
}

export function changesForTask(task?: AgentTaskRecord | null, events = task?.timelineEvents ?? []) {
  const changes = new Map<
    string,
    { id: string; files: string[]; status: string; diff?: DiffData }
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
  if (task?.changeSet) {
    const cs = task.changeSet;
    const diff = cs.diffData ?? changes.get(cs.id)?.diff;
    changes.set(cs.id, {
      id: cs.id,
      files: cs.changedFiles?.length ? cs.changedFiles : diff ? [diff.filePath] : [],
      status: cs.status || 'pending',
      diff,
    });
  }
  return Array.from(changes.values()).map((change) => {
    const decision = task?.reviewDecisions?.[change.id];
    const outcome = typeof decision === 'object' ? decision : undefined;
    const local = typeof decision === 'string' ? decision : outcome?.status;
    const terminalOnServer = change.status === 'accepted' || change.status === 'rejected';
    const status = terminalOnServer ? change.status : (local ?? change.status);
    return { ...change, status, outcome: outcome?.status === status ? outcome : undefined };
  });
}

export function taskStatus(task?: AgentTaskRecord | null) {
  if (!task) return 'idle';
  if (['failed', 'cancelled', 'interrupted'].includes(task.status)) return task.status;
  const changes = changesForTask(task);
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
    cancelled: 'Cancelled',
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
      if (!cached) return { ...task, serverTask: true };
      return {
        ...cached,
        ...task,
        status: ['failed', 'interrupted', 'cancelled'].includes(cached.status)
          ? cached.status
          : task.status,
        runCount: Math.max(cached.runCount || 0, task.runCount || 0),
        serverTask: true,
      };
    }),
    ...local.filter((task) => !serverIds.has(task.id)),
  ].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}
