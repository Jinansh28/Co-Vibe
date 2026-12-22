import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AuthContext } from '../auth/AuthProvider.js';
import { ResizeHandle, clampSize } from '../../components/layout/ResizeHandle.js';
import { fetchRuntime } from '../../lib/runtimeConfig.js';
import { apiUrl } from '../../lib/apiConfig.js';
import { AgentComposer } from './AgentComposer.js';
import { ChangeReviewCard, SavedRunDetails, ToolTimeline } from './ToolTimeline.js';
import {
  changesForTask,
  historyKey,
  mergeHistory,
  readHistory,
  statusLabel,
  taskStatus,
  writeHistory,
  type ActivityEvent,
  type AgentTaskRecord,
  type AgentTaskSummary,
  type DiffData,
  type ReviewOutcome,
} from './agentHistory.js';
import { makeRunRequest, readAgentProgress } from './agentRun.js';
import './agent.css';
import type { ReviewContext } from '../changeset/reviewModel.js';

const DEFAULT_AGENT_WIDTH = 350;
const DEFAULT_AGENT_MIN_WIDTH = 260;
const DEFAULT_AGENT_MAX_WIDTH = 520;

export interface VisualAttachment {
  base64: string;
  filePath: string;
  mimeType?: string;
}
export interface CodeSnippetAttachment {
  filePath: string;
  startLine: number;
  endLine: number;
  code: string;
}
export interface AgentPanelProps {
  readOnly?: boolean;
  historyAllowed?: boolean;
  isOpen: boolean;
  workspaceId?: string | null;
  onClose?: () => void;
  onReviewDiff?: (diffData: DiffData, context?: ReviewContext) => void;
  reviewOutcome?: ReviewOutcome | null;
  attachedImage?: VisualAttachment | null;
  onClearAttachment?: () => void;
  attachedSnippet?: CodeSnippetAttachment | null;
  onClearSnippet?: () => void;
  initialPrompt?: string;
  autoExecute?: boolean;
  autoRequestId?: number;
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  onResize?: (width: number) => void;
  onResetWidth?: () => void;
}

class HistoryDenied extends Error {}
function denied(response: Response) {
  return [401, 403, 404].includes(response.status);
}
function messageOf(reason: unknown) {
  return reason instanceof Error ? reason.message : 'The request failed.';
}

async function getResponseMessage(response: Response) {
  const text = await response.text().catch(() => '');
  try {
    const body = JSON.parse(text);
    if (typeof body.message === 'string') return body.message;
    if (typeof body.error === 'string') return body.error;
  } catch {
    /* Plain text responses are also supported. */
  }
  return text.slice(0, 1500) || response.statusText || 'Request failed.';
}

export function AgentPanel(props: AgentPanelProps) {
  const auth = useContext(AuthContext);
  return (
    <AgentWorkspacePanel key={JSON.stringify([auth?.user?.id, props.workspaceId])} {...props} />
  );
}

function AgentWorkspacePanel({
  isOpen,
  workspaceId,
  onClose,
  onReviewDiff,
  reviewOutcome,
  attachedImage,
  onClearAttachment,
  attachedSnippet,
  onClearSnippet,
  initialPrompt,
  autoExecute = false,
  autoRequestId,
  readOnly = false,
  historyAllowed = !readOnly,
  width,
  minWidth = DEFAULT_AGENT_MIN_WIDTH,
  maxWidth = DEFAULT_AGENT_MAX_WIDTH,
  onResize,
  onResetWidth,
}: AgentPanelProps) {
  const auth = useContext(AuthContext);
  const token = auth?.session?.access_token;
  const cacheKey = historyKey(auth?.user?.id, workspaceId);
  const [internalWidth, setInternalWidth] = useState(DEFAULT_AGENT_WIDTH);
  const [prompt, setPrompt] = useState('');
  const [attachment, setAttachment] = useState<VisualAttachment | null>(attachedImage ?? null);
  const [snippet, setSnippet] = useState<CodeSnippetAttachment | null>(attachedSnippet ?? null);
  const [executing, setExecuting] = useState(false);
  const [task, setTask] = useState<AgentTaskRecord | null>(null);
  const taskRef = useRef<AgentTaskRecord | null>(null);
  const [composerError, setComposerError] = useState('');
  const [modelInfo, setModelInfo] = useState<{ provider: string; model: string } | null>(null);
  const [view, setView] = useState<'stream' | 'history'>('stream');
  const [records, setRecords] = useState(() => readHistory(cacheKey, workspaceId));
  const recordsRef = useRef(records);
  const [serverTasks, setServerTasks] = useState<AgentTaskSummary[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyDenied, setHistoryDenied] = useState(false);
  const [syncWarning, setSyncWarning] = useState('');
  const busy = useRef(false);
  const mounted = useRef(true);
  const historyRequest = useRef(0);
  const detailRequest = useRef(0);
  const consumed = useRef<number | string | undefined>(undefined);
  const scroll = useRef<HTMLDivElement>(null);
  const followsTail = useRef(true);
  const draft = useRef({ prompt, attachment, snippet, onClearAttachment, onClearSnippet });
  draft.current = { prompt, attachment, snippet, onClearAttachment, onClearSnippet };
  const permissions = useRef({ readOnly, historyAllowed, historyDenied });
  permissions.current = { readOnly, historyAllowed, historyDenied };
  const blocked = readOnly || !historyAllowed || historyDenied;
  const shownTask =
    historyAllowed &&
    !historyDenied &&
    (!readOnly || (task?.serverTask && !task.timelineEvents?.length))
      ? task
      : null;
  const events = shownTask?.timelineEvents ?? [];
  const savedTasks =
    historyAllowed && !historyDenied ? mergeHistory(serverTasks, readOnly ? [] : records) : [];

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      historyRequest.current++;
      detailRequest.current++;
    };
  }, []);
  useEffect(() => {
    if (attachedImage !== undefined) setAttachment(attachedImage);
  }, [attachedImage]);
  useEffect(() => {
    if (attachedSnippet !== undefined) setSnippet(attachedSnippet);
  }, [attachedSnippet]);
  useEffect(() => {
    if (!isOpen || blocked) return;
    const controller = new AbortController();
    fetchRuntime('/api/v1/agent/info', { signal: controller.signal }, workspaceId || undefined)
      .then(async (response) => {
        const data = response.ok ? await response.json() : null;
        if (!controller.signal.aborted)
          setModelInfo(
            data?.ok && typeof data.provider === 'string' && typeof data.model === 'string'
              ? { provider: data.provider, model: data.model }
              : null
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setModelInfo(null);
      });
    return () => controller.abort();
  }, [isOpen, blocked, workspaceId]);

  const historyFetch = useCallback(
    (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (token) headers.set('Authorization', 'Bearer ' + token);
      return fetch(apiUrl(path), {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(8000),
      });
    },
    [token]
  );

  const publish = (record: AgentTaskRecord | null) => {
    taskRef.current = record;
    if (mounted.current) setTask(record);
  };
  const retain = (record: AgentTaskRecord) => {
    const next = [record, ...recordsRef.current.filter((previous) => previous.id !== record.id)];
    recordsRef.current = next;
    writeHistory(cacheKey, next);
    if (mounted.current) setRecords(next);
  };
  const fetchHistory = useCallback(async () => {
    if (!historyAllowed || !workspaceId) return;
    const id = ++historyRequest.current;
    setLoadingHistory(true);
    setHistoryError('');
    try {
      const response = await historyFetch(
        '/api/v1/workspaces/' + encodeURIComponent(workspaceId) + '/agent/tasks'
      );
      if (id !== historyRequest.current || !mounted.current) return;
      if (denied(response)) {
        setHistoryDenied(true);
        setServerTasks([]);
        setHistoryError('Workspace history access was denied.');
        return;
      }
      if (!response.ok) throw new Error('History is temporarily unavailable.');
      const data: { tasks?: AgentTaskSummary[] } = await response.json();
      if (id !== historyRequest.current || !mounted.current) return;
      setHistoryDenied(false);
      setServerTasks((data.tasks || []).filter((entry) => entry.workspaceId === workspaceId));
    } catch {
      if (id === historyRequest.current && mounted.current)
        setHistoryError(
          'Server history unavailable. Locally recorded runs may still be available.'
        );
    } finally {
      if (id === historyRequest.current && mounted.current) setLoadingHistory(false);
    }
  }, [historyAllowed, workspaceId, historyFetch]);

  useEffect(() => {
    if (isOpen && historyAllowed) void fetchHistory();
    return () => {
      historyRequest.current++;
    };
  }, [isOpen, historyAllowed, fetchHistory]);

  useEffect(() => {
    if (!historyAllowed) {
      detailRequest.current++;
      setLoadingDetails(false);
      setServerTasks([]);
      setHistoryDenied(false);
    }
  }, [historyAllowed]);

  useEffect(() => {
    if (!reviewOutcome) return;
    const apply = (record: AgentTaskRecord) => {
      if (!changesForTask(record).some((change) => change.id === reviewOutcome.changeSetId))
        return record;
      return {
        ...record,
        reviewDecisions: {
          ...record.reviewDecisions,
          [reviewOutcome.changeSetId]: reviewOutcome,
        },
      };
    };
    const existing = taskRef.current;
    let next = recordsRef.current.map(apply);
    if (existing) {
      const updated = apply(existing);
      if (updated !== existing) {
        taskRef.current = updated;
        setTask(updated);
        // A server-loaded conversation may not yet have a local history record.
        // Retain the confirmed review result for this account and workspace on reopen.
        next = [updated, ...next.filter((record) => record.id !== updated.id)];
      }
    }
    recordsRef.current = next;
    setRecords(next);
    writeHistory(cacheKey, next);
  }, [reviewOutcome, cacheKey]);

  useEffect(() => {
    if (view !== 'stream' || !isOpen || !followsTail.current || !scroll.current) return;
    scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [task, view, isOpen]);

  const chooseTask = async (summary: AgentTaskRecord) => {
    if (busy.current || loadingDetails || !historyAllowed || historyDenied) return;
    const request = ++detailRequest.current;
    setLoadingDetails(true);
    setHistoryError('');
    try {
      const cached = readOnly
        ? undefined
        : recordsRef.current.find((record) => record.id === summary.id);
      let selected = cached;
      if (summary.serverTask && workspaceId) {
        const response = await historyFetch(
          '/api/v1/agent/tasks/' + encodeURIComponent(summary.id)
        ).catch(() => null);
        if (request !== detailRequest.current || !mounted.current) return;
        if (response && denied(response))
          throw new HistoryDenied('This saved conversation is unavailable or access was denied.');
        if (response?.ok) {
          const data: { task?: AgentTaskRecord } = await response.json();
          if (!data.task || data.task.id !== summary.id || data.task.workspaceId !== workspaceId)
            throw new HistoryDenied('The conversation does not belong to this workspace.');
          selected = {
            ...cached,
            ...data.task,
            serverTask: true,
            timelineEvents: cached?.timelineEvents,
            savedConversationCount: cached?.savedConversationCount,
            reviewDecisions: cached?.reviewDecisions,
          };
        }
      }
      if (request !== detailRequest.current || !mounted.current) return;
      if (!selected)
        throw new Error(
          'Conversation details are unavailable. Try again when the server is reachable.'
        );
      publish(selected);
      setView('stream');
      followsTail.current = true;
    } catch (reason) {
      if (request === detailRequest.current && mounted.current) setHistoryError(messageOf(reason));
    } finally {
      if (request === detailRequest.current && mounted.current) setLoadingDetails(false);
    }
  };

  const startNew = () => {
    if (busy.current || loadingDetails || blocked) return;
    detailRequest.current++;
    publish(null);
    setComposerError('');
    setView('stream');
    followsTail.current = true;
  };

  const executeTask = async (
    textToSend: string,
    code: CodeSnippetAttachment | null,
    image: VisualAttachment | null
  ) => {
    const text = textToSend.trim();
    const allowed = permissions.current;
    if (
      allowed.readOnly ||
      !allowed.historyAllowed ||
      allowed.historyDenied ||
      !text ||
      busy.current ||
      loadingDetails
    )
      return;
    busy.current = true;
    setExecuting(true);
    setComposerError('');
    setSyncWarning('');
    setView('stream');
    followsTail.current = true;
    const previous = taskRef.current;
    const previousConversations = previous?.conversations || [];
    let taskId = previous?.id || crypto.randomUUID();
    let runId = crypto.randomUUID();
    let serverTask = previous?.serverTask === true;
    let syncFailed = false;
    let record: AgentTaskRecord | null = null;
    let writes = Promise.resolve();
    let lastState: ActivityEvent['state'] | undefined;
    let lastMessage = '';
    let lastTerminal: ActivityEvent | undefined;
    const startedAt = new Date().toISOString();
    const sync = (path: string, body: unknown, method = 'POST') => {
      if (!serverTask) return;
      writes = writes.then(async () => {
        if (syncFailed || permissions.current.readOnly || !permissions.current.historyAllowed)
          return;
        try {
          const response = await historyFetch(path, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
          if (!response.ok) syncFailed = true;
        } catch {
          syncFailed = true;
        }
      });
    };
    const taskPath = () => '/api/v1/agent/tasks/' + encodeURIComponent(taskId);
    const writeProgress = (event: ActivityEvent) =>
      sync(taskPath() + '/runs/' + encodeURIComponent(runId) + '/progress', event);
    const update = (event: ActivityEvent) => {
      if (!record) return;
      const latest = taskRef.current?.id === record.id ? taskRef.current : record;
      record = {
        ...record,
        reviewDecisions: latest.reviewDecisions,
        timelineEvents: [...(record.timelineEvents || []), event],
        hasDiff: Boolean(record.hasDiff || event.diffData),
      };
      publish(record);
    };
    let failure = '';
    let outcome = 'interrupted';
    let requestRejected = false;
    try {
      if (workspaceId && (!previous || serverTask)) {
        try {
          const path = previous
            ? '/api/v1/agent/tasks/' + encodeURIComponent(taskId) + '/conversations'
            : '/api/v1/workspaces/' + encodeURIComponent(workspaceId) + '/agent/tasks';
          const response = await historyFetch(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(previous ? { role: 'user', content: text } : { prompt: text }),
          });
          if (denied(response)) throw new HistoryDenied('Workspace agent access was denied.');
          if (!response.ok) throw new Error('History service unavailable.');
          if (!previous) {
            const created = await response.json();
            if (typeof created.taskId !== 'string' || typeof created.runId !== 'string')
              throw new Error('The task service did not return a task and run ID.');
            taskId = created.taskId;
            runId = created.runId;
            serverTask = true;
          }
        } catch (reason) {
          if (reason instanceof HistoryDenied) throw reason;
          syncFailed = true;
        }
      }
      if (permissions.current.readOnly || !permissions.current.historyAllowed)
        throw new HistoryDenied('Workspace edit access is required.');
      record = {
        ...previous,
        id: taskId,
        workspaceId: workspaceId || undefined,
        prompt: previous?.prompt || text,
        status: 'executing',
        serverTask,
        createdAt: previous?.createdAt || startedAt,
        startedAt,
        finishedAt: undefined,
        runCount: (previous?.runCount || 0) + 1,
        conversations: [...previousConversations, { role: 'user', content: text }],
        savedConversationCount: previous?.timelineEvents?.length
          ? previous.savedConversationCount
          : previousConversations.length,
        timelineEvents: [...(previous?.timelineEvents || [])],
      };
      update({
        taskId,
        runId,
        state: 'PENDING',
        stepName: 'User Request',
        message: text,
        source: 'user',
        ...(image
          ? { image: { mimeType: image.mimeType || 'image/png', base64: image.base64 } }
          : {}),
        ...(code ? { snippet: code } : {}),
      });

      const response = await fetchRuntime(
        '/api/v1/agent/run',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            makeRunRequest(text, taskId, runId, code, image, previousConversations)
          ),
        },
        workspaceId || undefined
      );
      if (!response.ok || !response.body) {
        requestRejected = !response.ok;
        throw new Error(
          'Runtime error (' + response.status + '): ' + (await getResponseMessage(response))
        );
      }
      await readAgentProgress(response.body, taskId, runId, (event) => {
        lastState = event.state;
        lastMessage = event.message;
        update(event);
        if (['SUCCESS', 'FAILED', 'CANCELLED'].includes(event.state)) lastTerminal = event;
        else {
          lastTerminal = undefined;
          writeProgress(event);
        }
      });
      if (lastState === 'SUCCESS') outcome = 'completed';
      else if (lastState === 'FAILED') {
        outcome = 'failed';
        failure = lastMessage;
      } else if (lastState === 'CANCELLED') {
        outcome = 'cancelled';
        failure = lastMessage || 'Task cancelled.';
      } else if (lastState === 'AWAITING_APPROVAL') outcome = 'awaiting_review';
      else throw new Error('The runtime stream closed before a final result was confirmed.');
      if (lastTerminal) {
        const pending = changesForTask(taskRef.current).some(
          (change) => change.status === 'pending'
        );
        if (lastTerminal.state === 'SUCCESS' && pending) {
          // The history progress service maps SUCCESS to completed. Persist the actual
          // response using the existing conversation endpoint while review stays pending.
          if (lastTerminal.message)
            sync(taskPath() + '/conversations', {
              role: 'assistant',
              content: lastTerminal.message,
            });
        } else {
          writeProgress(lastTerminal);
        }
      }
    } catch (reason) {
      failure = messageOf(reason);
      outcome = requestRejected || reason instanceof HistoryDenied ? 'failed' : 'interrupted';
      if (record)
        update({
          taskId,
          runId,
          state: 'FAILED',
          stepName: outcome === 'failed' ? 'Request failed' : 'Request interrupted',
          message: failure,
          source: 'client',
        });
    } finally {
      await writes;
      if (record) {
        const latest = taskRef.current?.id === record.id ? taskRef.current : record;
        const result: AgentTaskRecord = {
          ...record,
          reviewDecisions: latest.reviewDecisions,
          status: outcome,
          finishedAt: new Date().toISOString(),
          conversations: [
            ...(record.conversations || []),
            ...(lastMessage && ['SUCCESS', 'FAILED', 'CANCELLED'].includes(lastState || '')
              ? [{ role: 'assistant', content: lastMessage }]
              : []),
          ],
        };
        if (
          outcome === 'completed' &&
          changesForTask(result).some((change) => change.status === 'pending')
        )
          result.status = 'awaiting_review';
        if (
          serverTask &&
          !syncFailed &&
          permissions.current.historyAllowed &&
          !permissions.current.readOnly &&
          ['awaiting_review', 'interrupted', 'failed'].includes(result.status)
        ) {
          try {
            const response = await historyFetch(
              '/api/v1/agent/tasks/' + encodeURIComponent(taskId) + '/status',
              {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  status: result.status === 'interrupted' ? 'failed' : result.status,
                  ...(failure ? { error: failure } : {}),
                }),
              }
            );
            if (!response.ok) syncFailed = true;
          } catch {
            syncFailed = true;
          }
        }
        const runSummary = {
          id: runId,
          status: outcome,
          startedAt,
          completedAt: result.finishedAt,
          ...(failure ? { errorMessage: failure } : {}),
        };
        result.runs = [...(result.runs || []).filter((run) => run.id !== runId), runSummary];
        if (taskRef.current?.id === result.id)
          result.reviewDecisions = taskRef.current.reviewDecisions;
        publish(result);
        retain(result);
      }
      busy.current = false;
      if (mounted.current) {
        setExecuting(false);
        if (failure)
          setComposerError(
            failure.trim() +
              (/[.!?]$/.test(failure.trim()) ? '' : '.') +
              (outcome === 'interrupted'
                ? ' The run outcome is unconfirmed. Your draft is retained.'
                : ' Your draft is available to edit and resend.')
          );
        else {
          const current = draft.current;
          setPrompt((value) => (value.trim() === text ? '' : value));
          if (current.attachment === image) {
            setAttachment(null);
            if (image) current.onClearAttachment?.();
          }
          if (current.snippet === code) {
            setSnippet(null);
            if (code) current.onClearSnippet?.();
          }
        }
        if (syncFailed)
          setSyncWarning(
            'History could not be fully synchronized. This run is available in the local workspace history.'
          );
        if (!permissions.current.historyDenied) void fetchHistory();
      }
    }
  };

  const executeRef = useRef(executeTask);
  executeRef.current = executeTask;
  useEffect(() => {
    if (initialPrompt === undefined || blocked) return;
    const trigger = autoRequestId ?? initialPrompt;
    if (consumed.current === trigger) return;
    consumed.current = trigger;
    setPrompt(initialPrompt);
    if (autoExecute && !busy.current)
      void executeRef.current(
        initialPrompt,
        attachedSnippet ?? draft.current.snippet,
        attachedImage ?? draft.current.attachment
      );
  }, [initialPrompt, autoExecute, autoRequestId, attachedImage, attachedSnippet, blocked]);

  const effectiveWidth = clampSize(width ?? internalWidth, minWidth, maxWidth);
  const status = blocked
    ? 'read_only'
    : executing
      ? events.at(-1)?.state === 'PLANNING'
        ? 'planning'
        : events.at(-1)?.state === 'REPAIRING'
          ? 'needs_fix'
          : 'running'
      : taskStatus(shownTask);
  const tone =
    status === 'failed' || status === 'interrupted'
      ? 'error'
      : ['running', 'planning', 'needs_fix'].includes(status)
        ? 'working'
        : ['awaiting_review', 'cancelled', 'read_only'].includes(status)
          ? 'warning'
          : ['completed', 'accepted'].includes(status)
            ? 'success'
            : 'neutral';
  const visibleHistory = view === 'history' && historyAllowed && !historyDenied;
  return (
    <aside
      hidden={!isOpen}
      className="ws-agent ag-panel"
      data-testid="agent-panel"
      aria-label="AI Agent"
      style={{ width: effectiveWidth, display: isOpen ? 'flex' : 'none' }}
    >
      <ResizeHandle
        edge="left"
        currentSize={effectiveWidth}
        minSize={minWidth}
        maxSize={maxWidth}
        onResize={onResize ?? setInternalWidth}
        onReset={onResetWidth ?? (() => setInternalWidth(DEFAULT_AGENT_WIDTH))}
        label="Resize AI Agent Panel"
        testId="agent-resize-handle"
      />
      <header className="ag-header">
        <div className="ag-header-title">
          <span className="ag-brand-icon" aria-hidden="true">
            ✦
          </span>
          <strong>AI Agent</strong>
        </div>
        <div className="ag-header-actions">
          <button
            type="button"
            className="ag-icon-button"
            data-testid="clear-selected-task-btn"
            aria-label="New conversation"
            title="New conversation"
            disabled={blocked || executing || loadingDetails}
            onClick={startNew}
          >
            +
          </button>
          <button
            type="button"
            className="ag-icon-button"
            aria-label="Close Agent Panel"
            title="Close Agent Panel"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </header>
      <div className="ag-status-line">
        <span className="ag-status" data-tone={tone} role="status">
          <span className="ag-status-dot" data-tone={tone} />
          {blocked ? 'Read-only' : statusLabel(status)}
        </span>
        {modelInfo && !blocked ? (
          <span className="ag-model" title={modelInfo.provider + ' (' + modelInfo.model + ')'}>
            {modelInfo.provider} ({modelInfo.model})
          </span>
        ) : (
          !blocked && <span className="ag-model">Model unavailable</span>
        )}
      </div>
      <nav className="ag-nav" aria-label="Agent views">
        <button
          type="button"
          data-testid="agent-stream-tab"
          aria-pressed={!visibleHistory}
          onClick={() => setView('stream')}
        >
          Conversation{executing && <span className="ag-pulse" />}
        </button>
        <button
          type="button"
          data-testid="agent-history-tab"
          aria-pressed={visibleHistory}
          disabled={!historyAllowed || historyDenied}
          onClick={() => {
            setView('history');
            void fetchHistory();
          }}
        >
          History
          {savedTasks.length > 0 && (
            <span className="ag-history-count" data-testid="history-count-badge">
              {savedTasks.length}
            </span>
          )}
        </button>
      </nav>
      {visibleHistory ? (
        <div className="ag-scroll ag-history" data-testid="agent-history-list">
          <div className="ag-history-heading">
            <strong>Workspace conversations</strong>
            <button
              type="button"
              className="ag-text-button"
              onClick={() => void fetchHistory()}
              disabled={loadingHistory}
            >
              Refresh
            </button>
          </div>
          {executing && (
            <p className="ag-info">
              An agent task is running. Return to the conversation to follow it.
            </p>
          )}
          {historyError && (
            <p role="alert" className="ag-info">
              {historyError}
            </p>
          )}
          {loadingHistory && (
            <p role="status" className="ag-info">
              Loading history…
            </p>
          )}
          {!loadingHistory && !savedTasks.length && (
            <p className="ag-info">No saved conversations yet.</p>
          )}
          {savedTasks.map((item) => (
            <button
              type="button"
              key={item.id}
              className="ag-history-item"
              data-testid="history-task-item"
              aria-current={item.id === shownTask?.id ? 'true' : undefined}
              disabled={executing || loadingDetails}
              onClick={() => void chooseTask(item)}
            >
              <strong>{item.prompt}</strong>
              <span>
                {statusLabel(taskStatus(item))}
                {item.hasDiff && ' · Changes'}
                {item.runCount !== undefined &&
                  ' · ' + item.runCount + (item.runCount === 1 ? ' run' : ' runs')}
              </span>
              {item.createdAt && <small>{new Date(item.createdAt).toLocaleString()}</small>}
            </button>
          ))}
          {loadingDetails && (
            <p role="status" className="ag-info">
              Loading conversation…
            </p>
          )}
        </div>
      ) : (
        <div
          className="ag-scroll ag-conversation"
          ref={scroll}
          onScroll={(event) => {
            const el = event.currentTarget;
            followsTail.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
          }}
        >
          {blocked && !shownTask && (
            <div className="ag-empty">
              <div className="ag-empty-icon" aria-hidden="true">
                ✦
              </div>
              <h2>Edit access required</h2>
              <p>
                {historyAllowed && !historyDenied
                  ? 'Agent execution can modify files and run commands. You can browse workspace history.'
                  : 'Workspace agent access is unavailable.'}
                {historyDenied && historyAllowed && (
                  <button
                    type="button"
                    className="ag-text-button"
                    onClick={() => void fetchHistory()}
                  >
                    Retry workspace access
                  </button>
                )}
              </p>
            </div>
          )}
          {!blocked && !shownTask && (
            <div className="ag-empty">
              <div className="ag-empty-icon" aria-hidden="true">
                ✦
              </div>
              <h2>What would you like to build?</h2>
              <p>
                Describe a task, ask about code, or send selected code and a preview snapshot as
                context.
              </p>
            </div>
          )}
          {shownTask && (!blocked || (readOnly && historyAllowed && !historyDenied)) && (
            <>
              <div className="ag-task-title">
                <h2 title={shownTask.prompt}>{shownTask.prompt}</h2>
                {shownTask.createdAt && (
                  <small>{new Date(shownTask.createdAt).toLocaleString()}</small>
                )}
              </div>
              <SavedRunDetails task={shownTask} />
              <ToolTimeline events={events} executing={executing} />
              <ChangeReviewCard
                task={shownTask}
                events={events}
                executing={executing}
                readOnly={blocked}
                onReviewDiff={onReviewDiff}
              />
              {!executing && shownTask.finishedAt && (
                <div className="ag-outcome" data-testid="agent-outcome">
                  <strong>{statusLabel(taskStatus(shownTask))}</strong>
                  <small>
                    Run ended{' '}
                    {new Date(shownTask.finishedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </small>
                </div>
              )}
            </>
          )}
          {executing && !shownTask && (
            <p role="status" className="ag-info">
              Starting agent request…
            </p>
          )}
          {syncWarning && <p className="ag-info">{syncWarning}</p>}
        </div>
      )}
      <AgentComposer
        prompt={blocked ? '' : prompt}
        onPrompt={setPrompt}
        attachment={blocked ? null : attachment}
        snippet={blocked ? null : snippet}
        onRemoveAttachment={() => {
          setAttachment(null);
          onClearAttachment?.();
        }}
        onRemoveSnippet={() => {
          setSnippet(null);
          onClearSnippet?.();
        }}
        onSend={() => void executeTask(prompt, snippet, attachment)}
        disabled={blocked || executing || loadingDetails || visibleHistory}
        executing={executing}
        readOnly={blocked}
        error={blocked ? '' : composerError}
        continuing={Boolean(shownTask)}
      />
    </aside>
  );
}
