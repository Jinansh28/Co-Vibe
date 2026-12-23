import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AuthContext } from '../auth/AuthProvider.js';
import { ResizeHandle, clampSize } from '../../components/layout/ResizeHandle.js';
import { fetchRuntime } from '../../lib/runtimeConfig.js';
import { apiUrl } from '../../lib/apiConfig.js';
import { AgentComposer } from './AgentComposer.js';
import { AgentOperations } from './AgentOperations.js';
import { ChangeReviewCard, SavedRunDetails, ToolTimeline } from './ToolTimeline.js';
import {
  changesForTask,
  historyKey,
  mergeHistory,
  needsCheck,
  openRun,
  readHistory,
  statusLabel,
  taskStatus,
  withServerState,
  writeHistory,
  type ActivityEvent,
  type AgentTaskRecord,
  type AgentTaskSummary,
  type DiffData,
  type ReviewOutcome,
} from './agentHistory.js';
import { makeRunRequest, readAgentProgress } from './agentRun.js';
import {
  HistoryWriter,
  writeResult,
  type HistoryWrite,
  type WriteResult,
} from './historyWriter.js';
import './agent.css';
import type { ReviewContext } from '../changeset/reviewModel.js';

/** The runtime gets up to ten seconds to stop a run, so these answers can take longer. */
const RUNTIME_ANSWER_MS = 20_000;
const taskUrl = (taskId: string) => '/api/v1/agent/tasks/' + encodeURIComponent(taskId);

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
  const [cancelling, setCancelling] = useState(false);
  const [checking, setChecking] = useState(false);
  const [runNote, setRunNote] = useState('');
  /** The run whose progress this panel is reading. `saved` says whether the server knows it. */
  const activeRun = useRef<{
    taskId: string;
    runId: string;
    saved: boolean;
    cancelRequested: boolean;
  }>();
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

  // A long run can outlive the access token it started with.
  const historyFetchRef = useRef(historyFetch);
  historyFetchRef.current = historyFetch;
  /** Unsaved history by conversation. A further message in it first saves what is missing. */
  const writers = useRef(new Map<string, HistoryWriter>());
  const sendWrite = async ({ path, body, method = 'POST' }: HistoryWrite): Promise<WriteResult> => {
    if (permissions.current.readOnly || !permissions.current.historyAllowed) return 'refused';
    try {
      const response = await historyFetchRef.current(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return writeResult(response.status);
    } catch {
      return 'retry';
    }
  };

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
  /** Changes the shown task and its copy in this browser, if they are this one. */
  const amend = (id: string, change: (record: AgentTaskRecord) => AgentTaskRecord) => {
    if (taskRef.current?.id === id) publish(change(taskRef.current));
    if (!recordsRef.current.some((record) => record.id === id)) return;
    recordsRef.current = recordsRef.current.map((record) =>
      record.id === id ? change(record) : record
    );
    writeHistory(cacheKey, recordsRef.current);
    if (mounted.current) setRecords(recordsRef.current);
  };

  /** Compares a task with this user's runtime. It never runs or applies anything. */
  const checkTask = async (id: string) => {
    if (permissions.current.readOnly || !permissions.current.historyAllowed) return;
    setChecking(true);
    setRunNote('');
    let note = 'The saved state could not be checked. Try again when the server is reachable.';
    try {
      await writers.current.get(id)?.finish([]);
      const response = await historyFetchRef.current(taskUrl(id) + '/reconcile', {
        method: 'POST',
        signal: AbortSignal.timeout(RUNTIME_ANSWER_MS),
      });
      const data = response.ok ? await response.json() : null;
      if (data?.task?.id !== id || data.task.workspaceId !== workspaceId) return;
      note = data.unresolved?.message ?? '';
      if (!busy.current) amend(id, (record) => withServerState(record, data.task));
    } catch {
      // The note says it.
    } finally {
      if (mounted.current) {
        setChecking(false);
        if (taskRef.current?.id === id && !busy.current) setRunNote(note);
      }
    }
  };

  const requestCancel = (taskId: string, runId: string) =>
    historyFetchRef
      .current(taskUrl(taskId) + '/runs/' + encodeURIComponent(runId) + '/cancel', {
        method: 'POST',
        signal: AbortSignal.timeout(RUNTIME_ANSWER_MS),
      })
      .catch(() => null);

  /** Asks to stop the run on screen. It counts as cancelled once its last event says so. */
  const stopActiveRun = async () => {
    const run = activeRun.current;
    if (!run || run.cancelRequested) return;
    run.cancelRequested = true;
    setCancelling(true);
    setComposerError('');
    const saved = run.saved ? await requestCancel(run.taskId, run.runId) : null;
    if (saved?.status === 200) return;
    // The request may be unsaved or undelivered. The runtime here stops a run only once, however
    // often it is asked, so it can also be asked directly.
    const direct = await fetchRuntime(
      '/api/v1/agent/runs/' + encodeURIComponent(run.runId) + '/cancel',
      { method: 'POST' },
      workspaceId || undefined
    ).catch(() => null);
    if (saved?.ok || direct?.ok || activeRun.current !== run) return;
    run.cancelRequested = false;
    if (!mounted.current) return;
    setCancelling(false);
    setComposerError('The run could not be cancelled, so it may still be active. Try again.');
  };

  /** Stops a run whose progress this panel does not receive, for example after a reload. */
  const stopSavedRun = async (id: string, runId: string) => {
    setChecking(true);
    const response = await requestCancel(id, runId);
    if (response?.ok) return checkTask(id);
    if (!mounted.current) return;
    setChecking(false);
    setRunNote(
      response
        ? await getResponseMessage(response)
        : 'The cancellation is not confirmed. Try again when the server is reachable.'
    );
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
    setRunNote('');
    let onlyLocal = false;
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
          selected = withServerState(cached, data.task);
        } else onlyLocal = true;
      }
      if (request !== detailRequest.current || !mounted.current) return;
      if (!selected)
        throw new Error(
          'Conversation details are unavailable. Try again when the server is reachable.'
        );
      publish(selected);
      setView('stream');
      followsTail.current = true;
      if (onlyLocal)
        setRunNote(
          'The server did not answer. This is the copy in this browser, and it may be old.'
        );
      else if (needsCheck(selected)) void checkTask(selected.id);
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
    setRunNote('');
    setView('stream');
    followsTail.current = true;
  };

  /** The first save was late, so the conversation started as a local one. */
  const confirmServerTask = (id: string) => {
    amend(id, (record) => ({ ...record, serverTask: true }));
  };

  const settleProposal = (id: string, changeSetId: string, saved: boolean) =>
    amend(id, (record) => {
      const { [changeSetId]: _settled, ...others } = record.unsavedChanges ?? {};
      return saved
        ? { ...record, serverTask: true, unsavedChanges: others }
        : { ...record, unsavedChanges: { ...others, [changeSetId]: 'local' } };
    });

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
    setRunNote('');
    setView('stream');
    followsTail.current = true;
    const previous = taskRef.current;
    const previousConversations = previous?.conversations || [];
    let taskId = previous?.id || crypto.randomUUID();
    let runId = crypto.randomUUID();
    let serverTask = previous?.serverTask === true;
    let writer = writers.current.get(taskId);
    // A conversation that exists only in this browser has nothing to synchronize with.
    const saving = Boolean(workspaceId && (!previous || serverTask || (writer && !writer.refused)));
    if (!writer || writer.refused) writer = new HistoryWriter(sendWrite);
    const history = writer;
    history.startRun();
    let openToolCall: string | undefined;
    let record: AgentTaskRecord | null = null;
    let lastState: ActivityEvent['state'] | undefined;
    let lastMessage = '';
    let lastTerminal: ActivityEvent | undefined;
    const startedAt = new Date().toISOString();
    const sync = (
      path: string,
      body: unknown,
      method?: 'PATCH',
      onSettled?: HistoryWrite['onSettled']
    ) => {
      if (saving) history.add({ path, body, method, onSettled });
    };
    const taskPath = () => taskUrl(taskId);
    const writeProgress = (event: ActivityEvent) => {
      // The runtime runs one tool at a time, so a result belongs to the call that is open.
      let toolCallId: string | undefined;
      if (event.stepName === 'Execute Tool') toolCallId = openToolCall = crypto.randomUUID();
      else if (event.stepName === 'Tool Result') {
        toolCallId = openToolCall;
        openToolCall = undefined;
      }
      const proposal = event.diffData?.changeSetId;
      sync(
        taskPath() + '/runs/' + encodeURIComponent(runId) + '/progress',
        { ...event, toolCallId },
        undefined,
        proposal ? (saved) => settleProposal(taskId, proposal, saved) : undefined
      );
    };
    const update = (event: ActivityEvent) => {
      if (!record) return;
      const latest = taskRef.current?.id === record.id ? taskRef.current : record;
      const proposal = saving ? event.diffData?.changeSetId : undefined;
      record = {
        ...record,
        serverTask: latest.serverTask,
        reviewDecisions: latest.reviewDecisions,
        // A person can decide about it once the server has it.
        unsavedChanges: proposal
          ? { ...latest.unsavedChanges, [proposal]: 'waiting' }
          : latest.unsavedChanges,
        timelineEvents: [...(record.timelineEvents || []), event],
        hasDiff: Boolean(record.hasDiff || event.diffData),
      };
      publish(record);
    };
    let failure = '';
    let outcome = 'interrupted';
    let requestRejected = false;
    let cancelledFirst = false;
    try {
      if (saving && workspaceId) {
        const first: HistoryWrite = previous
          ? {
              path: taskPath() + '/conversations',
              body: { id: crypto.randomUUID(), runId, role: 'user', content: text },
            }
          : {
              path: '/api/v1/workspaces/' + encodeURIComponent(workspaceId) + '/agent/tasks',
              body: { prompt: text, taskId, runId },
            };
        // What an earlier message still misses has to be saved before this one.
        if (!(await history.finish([]))) history.add(first);
        else {
          const response = await historyFetch(first.path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(first.body),
          }).catch(() => null);
          if (response && denied(response))
            throw new HistoryDenied('Workspace agent access was denied.');
          // Another member's run is unfinished. A run beside it could not be saved.
          if (response?.status === 409) throw new HistoryDenied(await getResponseMessage(response));
          const result = response ? writeResult(response.status) : 'retry';
          if (result === 'retry') history.add(first);
          else if (result === 'refused') history.refuse();
          else if (!previous) {
            const created = await response!.json().catch(() => null);
            if (typeof created?.taskId === 'string' && typeof created.runId === 'string') {
              taskId = created.taskId;
              runId = created.runId;
              serverTask = true;
            } else history.refuse();
          }
        }
        writers.current.set(taskId, history);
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

      activeRun.current = {
        taskId,
        runId,
        saved: serverTask && !history.refused,
        cancelRequested: false,
      };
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
        // The cancellation was faster than the start, so the runtime refused the run.
        cancelledFirst = response.status === 409 && activeRun.current.cancelRequested;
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
      // The server keeps the task open for review if one of its changes still needs a decision.
      if (lastTerminal) writeProgress(lastTerminal);
    } catch (reason) {
      failure = cancelledFirst ? 'The run was cancelled before it started.' : messageOf(reason);
      outcome = cancelledFirst
        ? 'cancelled'
        : requestRejected || reason instanceof HistoryDenied
          ? 'failed'
          : 'interrupted';
      if (record)
        update({
          taskId,
          runId,
          state: cancelledFirst ? 'CANCELLED' : 'FAILED',
          stepName: cancelledFirst
            ? 'Task Cancelled'
            : outcome === 'failed'
              ? 'Request failed'
              : 'Request interrupted',
          message: failure,
          source: 'client',
        });
    } finally {
      const cancelRequested = activeRun.current?.cancelRequested ?? false;
      activeRun.current = undefined;
      if (record) {
        const latest = taskRef.current?.id === record.id ? taskRef.current : record;
        const result: AgentTaskRecord = {
          ...record,
          serverTask: latest.serverTask,
          reviewDecisions: latest.reviewDecisions,
          unsavedChanges: latest.unsavedChanges,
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
        // A lost connection says nothing about the run, so this is not its result.
        if (outcome === 'interrupted' || (!lastTerminal && result.status !== 'cancelled'))
          sync(
            taskPath() + '/status',
            {
              status: result.status,
              runId,
              ...(failure ? { error: failure } : {}),
            },
            'PATCH'
          );
        const runSummary = {
          id: runId,
          status: outcome,
          startedAt,
          ...(outcome === 'interrupted' ? {} : { completedAt: result.finishedAt }),
          ...(failure ? { errorMessage: failure } : {}),
        };
        result.runs = [...(result.runs || []).filter((run) => run.id !== runId), runSummary];
        publish(result);
        retain(result);
      }
      busy.current = false;
      if (mounted.current) {
        setExecuting(false);
        setCancelling(false);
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
      }
      // The answer is on screen by now. Saving may take longer and must not block the next message.
      const saved = !saving || !record || (await history.finish());
      if (saved && record && saving && !serverTask) confirmServerTask(record.id);
      // What the lost connection or the early cancellation left open, the runtime may know.
      if (saved && record && saving && (outcome === 'interrupted' || cancelRequested))
        await checkTask(record.id);
      if (mounted.current) {
        if (!saved)
          setSyncWarning(
            'History could not be fully synchronized. This run is available in the local workspace history.' +
              (history.refused
                ? ''
                : ' Your next message in this conversation will try to save the rest.')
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
      ? cancelling
        ? 'cancelling'
        : events.at(-1)?.state === 'PLANNING'
          ? 'planning'
          : events.at(-1)?.state === 'REPAIRING'
            ? 'needs_fix'
            : 'running'
      : taskStatus(shownTask);
  const unfinishedRun = openRun(shownTask);
  const canCheck = !blocked && needsCheck(shownTask);
  // A finished answer speaks for itself. These need words, also after a reload.
  const endedEarly = ['failed', 'cancelled', 'interrupted'].includes(shownTask?.status ?? '');
  const tone =
    status === 'failed' || status === 'interrupted'
      ? 'error'
      : ['running', 'planning', 'needs_fix'].includes(status)
        ? 'working'
        : ['awaiting_review', 'cancelling', 'cancelled', 'unconfirmed', 'read_only'].includes(
              status
            )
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
              {shownTask.serverTask && (
                <AgentOperations
                  key={shownTask.id}
                  taskId={shownTask.id}
                  active={executing}
                  unfinished={Boolean(shownTask.runs?.some((run) => !run.completedAt))}
                  changes={events.filter((event) => event.operation).length}
                  readOnly={blocked}
                  request={historyFetch}
                />
              )}
              <ChangeReviewCard
                task={shownTask}
                events={events}
                executing={executing}
                readOnly={blocked}
                onReviewDiff={onReviewDiff}
              />
              {!executing && (shownTask.finishedAt || endedEarly || canCheck || runNote) && (
                <div className="ag-outcome" data-testid="agent-outcome">
                  <strong>{statusLabel(taskStatus(shownTask))}</strong>
                  {shownTask.finishedAt && !unfinishedRun && (
                    <small>
                      Run ended{' '}
                      {new Date(shownTask.finishedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </small>
                  )}
                  {canCheck && (
                    <button
                      type="button"
                      className="ag-text-button"
                      disabled={checking}
                      onClick={() => void checkTask(shownTask.id)}
                    >
                      {checking ? 'Checking…' : 'Check again'}
                    </button>
                  )}
                  {canCheck && unfinishedRun && !shownTask.cancelling && (
                    <button
                      type="button"
                      className="ag-text-button"
                      disabled={checking}
                      onClick={() => void stopSavedRun(shownTask.id, unfinishedRun.id)}
                    >
                      Stop run
                    </button>
                  )}
                  {runNote && <small role="status">{runNote}</small>}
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
        onStop={() => void stopActiveRun()}
        cancelling={cancelling}
        disabled={blocked || executing || loadingDetails || visibleHistory}
        executing={executing}
        readOnly={blocked}
        error={blocked ? '' : composerError}
        continuing={Boolean(shownTask)}
      />
    </aside>
  );
}
