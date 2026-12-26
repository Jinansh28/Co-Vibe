// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session, User } from '@supabase/supabase-js';
import { AuthContext, type AuthContextType } from '../auth/AuthProvider.js';
import {
  AgentPanel,
  type AgentPanelProps,
  type CodeSnippetAttachment,
  type VisualAttachment,
} from './AgentPanel.js';
import { historyKey, type AgentTaskRecord, type DiffData } from './agentHistory.js';

const workspace = 'ws-test';
const pastId = 'task-past-1';
const sampleSnippet: CodeSnippetAttachment = {
  filePath: 'src/auth/jwt.ts',
  startLine: 12,
  endLine: 45,
  code: 'export function verifyToken(token: string) { return jwt.verify(token); }',
};
const snapshot: VisualAttachment = {
  filePath: 'index.html',
  mimeType: 'image/png',
  base64: 'aW1hZ2U=',
};
const diff: DiffData = {
  changeSetId: 'cs-1',
  filePath: 'src/button.ts',
  originalContent: 'old',
  modifiedContent: 'new',
  changedFiles: ['src/button.ts'],
};
const past: AgentTaskRecord = {
  id: pastId,
  workspaceId: workspace,
  prompt: 'Add login button',
  status: 'completed',
  createdAt: '2026-01-01T10:00:00Z',
  runCount: 1,
  hasDiff: true,
  changeSet: {
    id: diff.changeSetId,
    status: 'pending',
    diffData: diff,
    changedFiles: diff.changedFiles,
  },
  runs: [{ id: 'past-run', status: 'completed' }],
  toolCalls: [{ runId: 'past-run', toolName: 'read_file', result: 'Tool read_file finished' }],
  conversations: [
    { role: 'user', content: 'Add login button' },
    { role: 'assistant', content: 'Login button proposed.' },
  ],
};

function identity(id = 'user-a'): AuthContextType {
  const user = { id } as User;
  return {
    user,
    session: { user, access_token: 'test-token' } as Session,
    isLoading: false,
    signInWithEmail: vi.fn(),
    signUpWithEmail: vi.fn(),
    signOut: vi.fn(),
  };
}
function panel(props: Partial<AgentPanelProps> = {}, id = 'user-a') {
  return (
    <AuthContext.Provider value={identity(id)}>
      <AgentPanel isOpen {...props} />
    </AuthContext.Provider>
  );
}

type RunPayload = {
  taskId: string;
  runId: string;
  prompt: string;
  snippet?: CodeSnippetAttachment;
  image?: { base64: string; mimeType: string };
};
type EventFixture = { state: string; stepName: string; message: string; diffData?: DiffData };
const events = (payload: RunPayload, list: EventFixture[]) =>
  list
    .map((event) => JSON.stringify({ taskId: payload.taskId, runId: payload.runId, ...event }))
    .join('\n');
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

describe('AgentPanel', () => {
  let runRequests: RunPayload[];
  let calls: { url: string; method: string; body?: unknown }[];
  let historyStatus: number;
  let createStatus: number;
  let detailStatus: number;
  /** Answers to history writes, by the end of their address. Used up in order, then HTTP 200. */
  let writeStatuses: Record<string, number[]>;
  let serverTasks: AgentTaskRecord[];
  /** Answers of a test's own, by the end of the address. */
  let answers: Record<string, () => Response | Promise<Response>>;
  let runHandler: (request: RunPayload) => Promise<Response>;

  beforeEach(() => {
    localStorage.clear();
    runRequests = [];
    calls = [];
    historyStatus = createStatus = detailStatus = 200;
    writeStatuses = {};
    answers = {};
    serverTasks = [past];
    runHandler = async (payload) =>
      new Response(
        events(payload, [
          {
            state: 'SUCCESS',
            stepName: 'Task Complete',
            message: 'This code verifies JWT tokens.',
          },
        ])
      );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || 'GET';
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });
        const failure =
          method !== 'GET' &&
          Object.entries(writeStatuses)
            .find(([end]) => url.endsWith(end))?.[1]
            .shift();
        if (failure) return response({ error: 'Not saved' }, failure);
        const answer = Object.entries(answers).find(([end]) => url.endsWith(end))?.[1];
        if (answer) return answer();
        if (url.includes('/api/v1/agent/info'))
          return response({ ok: true, provider: 'Ollama', model: 'fixture-model' });
        if (url.endsWith('/api/v1/agent/run')) {
          runRequests.push(body as RunPayload);
          return runHandler(body as RunPayload);
        }
        if (url.includes('/workspaces/') && url.endsWith('/agent/tasks')) {
          if (method === 'GET') return response({ tasks: serverTasks }, historyStatus);
          return response({ taskId: 'created-task', runId: 'created-run' }, createStatus);
        }
        if (url.endsWith('/agent/tasks/' + pastId)) return response({ task: past }, detailStatus);
        return response({ ok: true });
      })
    );
  });
  afterEach(async () => {
    await act(async () => {});
    vi.unstubAllGlobals();
  });

  async function mount(props: Partial<AgentPanelProps> = {}, id = 'user-a') {
    const view = render(panel(props, id));
    if (!props.readOnly && props.historyAllowed !== false)
      await screen.findByText('Ollama (fixture-model)');
    await act(async () => {});
    return view;
  }
  const input = () => screen.getByRole('textbox', { name: 'Agent prompt' }) as HTMLTextAreaElement;
  const send = () => screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement;
  async function submit(text: string) {
    fireEvent.change(input(), { target: { value: text } });
    await act(async () => {
      fireEvent.click(send());
    });
  }

  it('shows the idle composer and the single real agent mode, with removable code and snapshot context', async () => {
    const clearCode = vi.fn(),
      clearImage = vi.fn();
    await mount({
      attachedSnippet: sampleSnippet,
      attachedImage: snapshot,
      onClearSnippet: clearCode,
      onClearAttachment: clearImage,
    });
    expect(screen.getByText('What would you like to build?')).toBeTruthy();
    expect(input().value).toBe('');
    expect(send().disabled).toBe(true);
    expect(screen.getByTestId('agent-snippet-text').textContent).toContain('src/auth/jwt.ts');
    expect(screen.getByTestId('agent-attachment-thumbnail').getAttribute('src')).toBe(
      'data:image/png;base64,' + snapshot.base64
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove code snippet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove attachment' }));
    expect(clearCode).toHaveBeenCalledOnce();
    expect(clearImage).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('agent-snippet-badge')).toBeNull();
    expect(screen.queryByTestId('agent-attachment-badge')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('submits with Enter, preserves Shift+Enter, and forwards code and image through the existing contract', async () => {
    await mount({ attachedSnippet: sampleSnippet, attachedImage: snapshot });
    fireEvent.change(input(), { target: { value: 'Explain scenarios\nwith examples' } });
    expect(fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true })).toBe(true);
    expect(runRequests).toHaveLength(0);
    await act(async () => {
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    await screen.findByText('This code verifies JWT tokens.');
    expect(runRequests).toHaveLength(1);
    expect(runRequests[0].prompt).toContain('[Code Snippet: src/auth/jwt.ts:L12-L45]');
    expect(runRequests[0].prompt).toContain('Explain scenarios\nwith examples');
    expect(runRequests[0].snippet).toEqual(sampleSnippet);
    expect(runRequests[0].image).toEqual({ mimeType: 'image/png', base64: snapshot.base64 });
    await waitFor(() => expect(input().value).toBe(''));
    expect(screen.queryByTestId('agent-attachment-badge')).toBeNull();
  });

  it('prevents duplicate submissions and preserves a running task while hidden, resized and in history', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    runHandler = async (payload) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(ctrl) {
            controller = ctrl;
            ctrl.enqueue(
              new TextEncoder().encode(
                events(payload, [
                  {
                    state: 'EXECUTING',
                    stepName: 'Execute Tool',
                    message: 'Executing tool read_file',
                  },
                ]) + '\n'
              )
            );
          },
        })
      );
    const view = await mount({ workspaceId: workspace });
    fireEvent.change(input(), { target: { value: 'Inspect the source' } });
    await act(async () => {
      fireEvent.click(send());
      fireEvent.keyDown(input(), { key: 'Enter' });
    });
    await screen.findByText('Executing tool read_file');
    expect(runRequests).toHaveLength(1);
    expect(send().disabled).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'New conversation' }) as HTMLButtonElement).disabled
    ).toBe(true);
    const live = screen.getByTestId('agent-panel');
    await act(async () =>
      view.rerender(panel({ workspaceId: workspace, isOpen: false, width: 280 }))
    );
    expect(live.hidden).toBe(true);
    await act(async () =>
      view.rerender(panel({ workspaceId: workspace, isOpen: true, width: 320 }))
    );
    expect(screen.getByTestId('agent-panel')).toBe(live);
    expect(screen.getByText('Executing tool read_file')).toBeTruthy();
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    expect(((await screen.findByTestId('history-task-item')) as HTMLButtonElement).disabled).toBe(
      true
    );
    fireEvent.click(screen.getByTestId('agent-stream-tab'));
    await act(async () => {
      controller.enqueue(
        new TextEncoder().encode(
          events(runRequests[0], [
            { state: 'EXECUTING', stepName: 'Tool Result', message: 'Tool read_file finished' },
            { state: 'SUCCESS', stepName: 'Task Complete', message: 'Read operation returned.' },
          ])
        )
      );
      controller.close();
    });
    await screen.findByText('Read operation returned.');
    await waitFor(() => expect(input().value).toBe(''));
    expect(runRequests).toHaveLength(1);
  });

  it('retains prompt and attachments after an HTTP failure and allows an explicit retry', async () => {
    runHandler = async () => response({ error: 'Selected model cannot process images' }, 503);
    await mount({ attachedSnippet: sampleSnippet, attachedImage: snapshot });
    await submit('Analyze this preview');
    await screen.findByText(/Selected model cannot process images.*draft/i);
    expect(input().value).toBe('Analyze this preview');
    expect(screen.getByTestId('agent-attachment-badge')).toBeTruthy();
    expect(screen.getByTestId('agent-snippet-badge')).toBeTruthy();
    expect(send().disabled).toBe(false);
    runHandler = async (payload) =>
      new Response(
        events(payload, [
          { state: 'SUCCESS', stepName: 'Task Complete', message: 'Retry succeeded.' },
        ])
      );
    await act(async () => fireEvent.click(send()));
    await screen.findByText('Retry succeeded.');
    expect(runRequests).toHaveLength(2);
    expect(runRequests[1].image).toEqual(runRequests[0].image);
  });

  it('reports an interrupted stream without claiming success', async () => {
    runHandler = async (payload) =>
      new Response(
        events(payload, [
          { state: 'EXECUTING', stepName: 'Model Query', message: 'Querying model' },
        ])
      );
    await mount();
    await submit('Inspect files');
    await screen.findByText(/stream closed before a final result.*draft/i);
    expect(screen.getByTestId('agent-outcome').textContent).toContain('Interrupted');
    expect(input().value).toBe('Inspect files');
  });

  it('displays only the supplied activities, keeps pending approval after a successful response, and reflects review outcome', async () => {
    const review = vi.fn();
    runHandler = async (payload) =>
      new Response(
        events(payload, [
          { state: 'PLANNING', stepName: 'Gather Context', message: 'Retrieving context' },
          { state: 'EXECUTING', stepName: 'Execute Tool', message: 'Executing tool write_file' },
          {
            state: 'AWAITING_APPROVAL',
            stepName: 'Diff Review',
            message: 'Proposed modifications to src/button.ts',
            diffData: diff,
          },
          { state: 'EXECUTING', stepName: 'Tool Result', message: 'Tool write_file finished' },
          { state: 'EXECUTING', stepName: 'Run Tests', message: 'Running automated tests' },
          { state: 'SUCCESS', stepName: 'Task Complete', message: 'Prepared the changes.' },
        ])
      );
    const view = await mount({ workspaceId: workspace, onReviewDiff: review });
    await submit('Update button');
    await screen.findByText('Prepared the changes.');
    await waitFor(() =>
      expect(screen.getByTestId('agent-outcome').textContent).toContain('Awaiting review')
    );
    expect(screen.getByText('Tool write_file finished')).toBeTruthy();
    const startedTool = screen.getByText('Executing tool write_file').closest('li');
    expect(startedTool?.textContent).toContain('Returned');

    expect(screen.queryByText(/tests passed/i)).toBeNull();
    expect(screen.getByTestId('agent-review-card').textContent).toContain('1 affected file');
    // The run has ended. The server keeps the task open for review, so no status is claimed here.
    const saved = calls.filter((call) => call.url.endsWith('/runs/created-run/progress'));
    expect(saved.at(-1)?.body).toMatchObject({
      state: 'SUCCESS',
      message: 'Prepared the changes.',
    });
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
    fireEvent.click(screen.getByTestId('review-diff-button'));
    expect(review).toHaveBeenCalledWith(diff, expect.objectContaining({ status: 'pending' }));
    await act(async () =>
      view.rerender(panel({ workspaceId: workspace, onReviewDiff: review, isOpen: false }))
    );
    await act(async () => view.rerender(panel({ workspaceId: workspace, onReviewDiff: review })));
    expect(screen.getByTestId('review-diff-button')).toBeTruthy();
    await act(async () =>
      view.rerender(
        panel({
          workspaceId: workspace,
          reviewOutcome: { changeSetId: diff.changeSetId, status: 'accepted' },
        })
      )
    );
    expect(screen.queryByTestId('review-diff-button')).toBeNull();
    expect(screen.getByTestId('agent-outcome').textContent).toContain('Changes accepted');
  });

  it('restores the exact saved proposal and review failure after reopening the workspace', async () => {
    const review = vi.fn();
    const first = await mount({ workspaceId: workspace, onReviewDiff: review });
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    await screen.findByText('Add login button');
    await act(async () => fireEvent.click(screen.getByTestId('history-task-item')));
    await act(async () =>
      first.rerender(
        panel({
          workspaceId: workspace,
          onReviewDiff: review,
          reviewOutcome: {
            changeSetId: diff.changeSetId,
            status: 'conflicted',
            message: 'Original changed',
          },
        })
      )
    );
    expect(screen.getByTestId('agent-review-card').textContent).toContain('Conflicted');
    first.unmount();
    await mount({ workspaceId: workspace, onReviewDiff: review });
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    await screen.findByText('Add login button');
    await act(async () => fireEvent.click(screen.getByTestId('history-task-item')));
    expect(screen.getByTestId('agent-review-card').textContent).toContain('Conflicted');
    fireEvent.click(screen.getByTestId('review-diff-button'));
    expect(review).toHaveBeenCalledWith(
      diff,
      expect.objectContaining({ status: 'conflicted', message: 'Original changed', taskId: pastId })
    );
  });

  it('renders confirmed failure and cancellation events without fake controls', async () => {
    runHandler = async (payload) =>
      new Response(
        events(payload, [
          {
            state: 'FAILED',
            stepName: 'Execute Tool',
            message: 'Tool failed: permission rejected',
          },
        ])
      );
    await mount();
    await submit('Execute a tool');
    expect(screen.getByTestId('agent-outcome').textContent).toContain('Failed');
    expect(screen.getByTestId('agent-timeline').textContent).toContain(
      'Tool failed: permission rejected'
    );
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    runHandler = async (payload) =>
      new Response(
        events(payload, [
          { state: 'CANCELLED', stepName: 'Task Cancelled', message: 'Task cancelled by runtime' },
        ])
      );
    await submit('Another task');
    expect(screen.getByTestId('agent-outcome').textContent).toContain('Cancelled');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('loads authorized saved conversations and continues the original task with prior conversation context', async () => {
    const review = vi.fn();
    await mount({ workspaceId: workspace, onReviewDiff: review });
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    await screen.findByText('Add login button');
    await act(async () => fireEvent.click(screen.getByTestId('history-task-item')));
    expect(screen.getByText('Login button proposed.')).toBeTruthy();
    expect(screen.getByTestId('agent-review-card')).toBeTruthy();
    fireEvent.click(screen.getByTestId('review-diff-button'));
    expect(review).toHaveBeenCalledWith(diff, expect.objectContaining({ status: 'pending' }));
    await submit('Explain the proposed change');
    expect(runRequests[0].taskId).toBe(pastId);
    expect(runRequests[0].prompt).toContain('Login button proposed.');
    expect(
      calls.some((call) => call.url.endsWith('/conversations') && call.method === 'POST')
    ).toBe(true);
    expect(screen.getByText('This code verifies JWT tokens.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    expect(screen.getByText('What would you like to build?')).toBeTruthy();
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    expect(await screen.findByText('Add login button')).toBeTruthy();
  });

  it('keeps local history scoped to the authenticated user and workspace, ignoring the old unscoped cache', async () => {
    serverTasks = [];
    historyStatus = 503;
    localStorage.setItem(
      'co_vibe_agent_tasks_' + workspace,
      JSON.stringify([{ ...past, prompt: 'Unscoped private history' }])
    );
    const view = await mount({ workspaceId: workspace });
    await submit('Private user A task');
    await waitFor(() =>
      expect(localStorage.getItem(historyKey('user-a', workspace)!)).toContain(
        'Private user A task'
      )
    );
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    expect(await screen.findByText('Private user A task')).toBeTruthy();
    await act(async () => view.rerender(panel({ workspaceId: workspace }, 'user-b')));
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    await screen.findByText('No saved conversations yet.');
    expect(screen.queryByText('Private user A task')).toBeNull();
    expect(screen.queryByText('Unscoped private history')).toBeNull();
  });

  it('blocks denied task creation and never falls back to runtime execution on an authorization error', async () => {
    createStatus = 403;
    await mount({ workspaceId: workspace });
    await submit('Modify a file');
    await screen.findByText(/Workspace agent access was denied.*draft/i);
    expect(runRequests).toHaveLength(0);
    expect(input().value).toBe('Modify a file');
  });

  it('allows a verified viewer to browse server history and inspect the saved proposal without mutation actions', async () => {
    const viewDiff = vi.fn();
    await mount({
      onReviewDiff: viewDiff,
      workspaceId: workspace,
      readOnly: true,
      historyAllowed: true,
      initialPrompt: 'Run shell command',
      autoExecute: true,
    });
    expect(send().disabled).toBe(true);
    expect(input().disabled).toBe(true);
    expect(runRequests).toHaveLength(0);
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    await screen.findByText('Add login button');
    await act(async () => fireEvent.click(screen.getByTestId('history-task-item')));
    expect(screen.getByText('Login button proposed.')).toBeTruthy();
    expect(screen.queryByTestId('review-diff-button')).toBeNull();
    fireEvent.click(screen.getByTestId('view-diff-button'));
    expect(viewDiff).toHaveBeenCalledWith(diff, expect.objectContaining({ status: 'pending' }));
    expect(runRequests).toHaveLength(0);
  });

  it('rejects unauthorized saved conversation detail even when locally cached', async () => {
    detailStatus = 403;
    await mount({ workspaceId: workspace });
    fireEvent.click(screen.getByTestId('agent-history-tab'));
    await screen.findByText('Add login button');
    await act(async () => fireEvent.click(screen.getByTestId('history-task-item')));
    expect(screen.getByText(/conversation is unavailable or access was denied/i)).toBeTruthy();
    expect(screen.queryByText('Login button proposed.')).toBeNull();
  });

  it('executes explicit editor actions once and accepts a later identical action with a new request ID', async () => {
    const props = {
      initialPrompt: 'Refactor this function',
      attachedSnippet: sampleSnippet,
      autoExecute: true,
      autoRequestId: 1,
    };
    const view = await mount(props);
    await waitFor(() => expect(runRequests).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId('agent-outcome').textContent).toContain('Response complete')
    );
    await act(async () => view.rerender(panel(props)));
    expect(runRequests).toHaveLength(1);
    await act(async () => view.rerender(panel({ ...props, autoRequestId: 2 })));
    await waitFor(() => expect(runRequests).toHaveLength(2));
  });

  describe('when the history service fails', () => {
    const writes = (end: string) =>
      calls.filter(({ url, method }) => method !== 'GET' && url.endsWith(end));
    const tools = [
      { state: 'EXECUTING', stepName: 'Execute Tool', message: 'Executing tool read_file' },
      { state: 'EXECUTING', stepName: 'Tool Result', message: 'Tool read_file finished' },
    ];
    const done = { state: 'SUCCESS', stepName: 'Task Complete', message: 'All done.' };
    const warning = () => screen.queryByText(/could not be fully synchronized/);
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 });
      runHandler = async (payload) => new Response(events(payload, [...tools, done]));
    });
    afterEach(() => vi.useRealTimers());

    it('repeats a failed write with the same IDs, keeps the order, and runs the agent once', async () => {
      writeStatuses = { '/progress': [200, 503, 504] };
      render(panel({ workspaceId: workspace }));
      await submit('Inspect files');
      await screen.findByText('All done.');
      await waitFor(() => expect(writes('/progress')).toHaveLength(5), { timeout: 8000 });
      const sent = writes('/progress').map(({ body }) => body as Record<string, string>);
      expect(sent.map(({ stepName }) => stepName)).toEqual([
        'Execute Tool',
        'Tool Result',
        'Tool Result',
        'Tool Result',
        'Task Complete',
      ]);
      const ids = new Set(sent.slice(0, 4).map(({ toolCallId }) => toolCallId));
      expect(ids.size).toBe(1);
      expect([...ids][0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(sent[4].toolCallId).toBeUndefined();
      expect(runRequests).toHaveLength(1);
      expect(warning()).toBeNull();
    });

    it('never sends the completion over a missing record, says so, and saves it later', async () => {
      writeStatuses = { '/progress': Array(6).fill(503) };
      render(panel({ workspaceId: workspace }));
      await submit('Inspect files');
      await screen.findByText('All done.');
      await waitFor(() => expect(warning()).not.toBeNull(), { timeout: 20000 });
      expect(
        writes('/progress').map(({ body }) => (body as { stepName: string }).stepName)
      ).not.toContain('Task Complete');
      expect(runRequests).toHaveLength(1);

      writeStatuses = {};
      calls = [];
      await submit('Continue');
      await waitFor(() => expect(writes('/progress').length).toBeGreaterThanOrEqual(6), {
        timeout: 8000,
      });
      const order = calls
        .filter(({ method }) => method !== 'GET')
        .map(({ url, body }) =>
          url.endsWith('/conversations') ? 'message' : (body as { stepName?: string }).stepName
        );
      // What the first message still missed, then the second message with its own run.
      expect(order.slice(0, 4)).toEqual([
        'Execute Tool',
        'Tool Result',
        'Task Complete',
        'message',
      ]);
      const [message] = writes('/conversations');
      expect(message.body).toMatchObject({ runId: runRequests[1].runId, content: 'Continue' });
      expect(runRequests).toHaveLength(2);
    }, 40000);

    it('repeats a failed start with the IDs that the agent already runs with', async () => {
      writeStatuses = { '/agent/tasks': [503] };
      render(panel({ workspaceId: workspace }));
      await submit('Inspect files');
      await screen.findByText('All done.');
      await waitFor(() => expect(writes('/progress')).toHaveLength(3), { timeout: 8000 });
      const [first, second] = writes('/agent/tasks').map(({ body }) => body);
      expect(second).toEqual(first);
      expect(first).toEqual({
        prompt: 'Inspect files',
        taskId: runRequests[0].taskId,
        runId: runRequests[0].runId,
      });
      expect(runRequests).toHaveLength(1);
    });

    it('starts no run while the server knows an unfinished one of another member', async () => {
      render(panel({ workspaceId: workspace }));
      await submit('Inspect files');
      await screen.findByText('All done.');
      await waitFor(() => expect(writes('/progress')).toHaveLength(3));
      writeStatuses = { '/conversations': [409] };
      await submit('Continue');
      await waitFor(() => expect(writes('/conversations')).toHaveLength(1));
      expect(await screen.findByText(/Your draft is available to edit and resend/)).toBeTruthy();
      expect(input().value).toBe('Continue');
      expect(runRequests).toHaveLength(1);
      expect(writes('/progress')).toHaveLength(3);

      // Once the other run has ended, the same message can be sent.
      await submit('Continue');
      await waitFor(() => expect(runRequests).toHaveLength(2));
      await waitFor(() => expect(writes('/progress')).toHaveLength(6));
    });

    it('stops after a refusal and says that the run is only stored here', async () => {
      writeStatuses = { '/progress': [409] };
      render(panel({ workspaceId: workspace }));
      await submit('Inspect files');
      await screen.findByText('All done.');
      await waitFor(() => expect(warning()).not.toBeNull());
      expect(warning()?.textContent).not.toContain('try to save the rest');
      expect(writes('/progress')).toHaveLength(1);
    });
  });

  describe('stopping and checking a run (TASK-062)', () => {
    const CANCEL = '/agent/tasks/created-task/runs/created-run/cancel';
    const DIRECT = '/api/v1/agent/runs/created-run/cancel';
    const RECONCILE = '/reconcile';
    const sent = (end: string) =>
      calls.filter(({ url, method }) => method === 'POST' && url.endsWith(end));
    const outcome = () => screen.getByTestId('agent-outcome').textContent;
    const stop = () => screen.getByTestId('agent-stop-button') as HTMLButtonElement;
    const saved = (change: Partial<AgentTaskRecord>): AgentTaskRecord => ({
      ...past,
      id: 'created-task',
      prompt: 'Long task',
      hasDiff: false,
      cancelling: false,
      changeSet: null,
      runs: [],
      ...change,
    });
    const reconciled = (change: Partial<AgentTaskRecord>, unresolved?: object) => () =>
      response({ ok: true, task: saved(change), ...(unresolved ? { unresolved } : {}) });

    /** Starts a run that stays active until the test ends its stream. */
    async function startRun(first: EventFixture[] = []) {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      runHandler = async () =>
        new Response(
          new ReadableStream<Uint8Array>({ start: (value) => void (controller = value) })
        );
      await mount({ workspaceId: workspace });
      await submit('Long task');
      const emit = (list: EventFixture[]) =>
        act(async () =>
          controller.enqueue(new TextEncoder().encode(events(runRequests[0], list) + '\n'))
        );
      await emit([{ state: 'EXECUTING', stepName: 'Model Query', message: 'Thinking' }, ...first]);
      await screen.findByText('Thinking');
      return { emit, close: () => act(async () => controller.close()) };
    }
    const openSaved = async () => {
      await mount({ workspaceId: workspace });
      fireEvent.click(screen.getByTestId('agent-history-tab'));
      const item = await screen.findByTestId('history-task-item');
      await act(async () => fireEvent.click(item));
    };

    it('shows a run as cancelled only once it has stopped, and asks once', async () => {
      answers[CANCEL] = () => response({ ok: true, status: 'cancelling' }, 202);
      answers[RECONCILE] = reconciled({ status: 'cancelled' });
      const run = await startRun();
      await act(async () => {
        fireEvent.click(stop());
        fireEvent.click(stop());
      });
      expect(sent(CANCEL)).toHaveLength(1);
      expect(stop().disabled).toBe(true);
      expect(stop().textContent).toBe('Stopping…');
      expect(screen.getByTestId('agent-panel').textContent).not.toContain('Cancelled');
      await run.emit([{ state: 'CANCELLED', stepName: 'Task Cancelled', message: 'It stopped.' }]);
      await run.close();
      await waitFor(() => expect(outcome()).toContain('Cancelled'));
      expect(calls.some(({ method }) => method === 'PATCH')).toBe(false);
    });

    it('shows the result if the run finished before the request arrived', async () => {
      answers[CANCEL] = () => response({ ok: true, status: 'completed' });
      answers[RECONCILE] = reconciled({ status: 'completed' });
      const run = await startRun();
      await act(async () => fireEvent.click(stop()));
      await run.emit([{ state: 'SUCCESS', stepName: 'Task Complete', message: 'Finished first.' }]);
      await run.close();
      await waitFor(() => expect(outcome()).toContain('Response complete'));
    });

    it('asks the runtime directly if the request could not be saved, and says if both fail', async () => {
      answers[DIRECT] = () => response({ error: 'Offline' }, 503);
      answers[CANCEL] = () => response({ error: 'Not saved' }, 503);
      const run = await startRun();
      await act(async () => fireEvent.click(stop()));
      expect(sent(DIRECT)).toHaveLength(1);
      await screen.findByText(/could not be cancelled, so it may still be active/);
      expect(stop().disabled).toBe(false);

      answers[DIRECT] = () => response({ state: 'cancelled' });
      await act(async () => fireEvent.click(stop()));
      expect(sent(DIRECT)).toHaveLength(2);
      expect(stop().disabled).toBe(true);
      await run.close();
    });

    it('calls a run cancelled that the runtime refused because of an earlier request', async () => {
      let refuse!: (value: Response) => void;
      await mount({ workspaceId: workspace });
      runHandler = () => new Promise((resolve) => (refuse = resolve));
      answers[CANCEL] = () => response({ ok: true, status: 'cancelled' });
      answers[RECONCILE] = reconciled({ status: 'cancelled' });
      await submit('Long task');
      await act(async () => fireEvent.click(stop()));
      await act(async () => refuse(response({ error: 'Already cancelled' }, 409)));
      await waitFor(() => expect(outcome()).toContain('Cancelled'));
    });

    it('checks a lost connection, and does not call it a failure', async () => {
      const openRunState = { id: 'created-run', status: 'running', startedByYou: true };
      answers[RECONCILE] = reconciled(
        { status: 'interrupted', runs: [openRunState] },
        { code: 'RUNTIME_OFFLINE', message: 'The runtime is offline.' }
      );
      const run = await startRun();
      await run.close();
      await screen.findByText('The runtime is offline.');
      expect(outcome()).toContain('Interrupted');
      expect(calls.find(({ method }) => method === 'PATCH')?.body).toMatchObject({
        status: 'interrupted',
        runId: 'created-run',
      });

      answers[RECONCILE] = reconciled({
        status: 'completed',
        runs: [{ ...openRunState, status: 'completed', completedAt: '2026-01-01T10:01:00Z' }],
      });
      await act(async () => fireEvent.click(screen.getByText('Check again')));
      await waitFor(() => expect(outcome()).toContain('Response complete'));
      expect(screen.queryByText('Check again')).toBeNull();
      expect(runRequests).toHaveLength(1);
    });

    it('checks an unfinished run after a reload, and can stop it', async () => {
      const running = saved({
        status: 'executing',
        runs: [{ id: 'created-run', status: 'running', startedByYou: true }],
      });
      serverTasks = [running];
      answers['/agent/tasks/created-task'] = () => response({ task: running });
      answers[RECONCILE] = () => response({ ok: true, task: running });
      await openSaved();
      await waitFor(() => expect(sent(RECONCILE)).toHaveLength(1));

      answers[CANCEL] = () => response({ ok: true, status: 'cancelling' }, 202);
      answers[RECONCILE] = reconciled(
        { ...running, cancelling: true },
        { code: 'STILL_STOPPING', message: 'The agent has not stopped yet.' }
      );
      const stopRun = await screen.findByText('Stop run');
      await act(async () => fireEvent.click(stopRun));
      await screen.findByText('The agent has not stopped yet.');
      expect(outcome()).toContain('Cancelling');
      answers[RECONCILE] = reconciled({ status: 'cancelled', runs: [] });
      await act(async () => fireEvent.click(screen.getByText('Check again')));
      await waitFor(() => expect(outcome()).toContain('Cancelled'));
    });

    it('cannot stop the run of another person', async () => {
      const others = saved({
        status: 'executing',
        runs: [{ id: 'created-run', status: 'running', startedByYou: false }],
      });
      serverTasks = [others];
      answers['/agent/tasks/created-task'] = () => response({ task: others });
      await openSaved();
      expect(screen.getByText('Long task')).toBeTruthy();
      expect(screen.queryByText('Stop run')).toBeNull();
      expect(sent(RECONCILE)).toHaveLength(0);
    });

    it('offers a proposal for review only after it is saved', async () => {
      let save!: (value: Response) => void;
      const run = await startRun();
      answers['/progress'] = () => new Promise((resolve) => (save = resolve));
      await run.emit([
        {
          state: 'AWAITING_APPROVAL',
          stepName: 'Diff Review',
          message: 'Proposed',
          diffData: diff,
        },
      ]);
      await screen.findByText(/Not saved yet/);
      expect(screen.queryByTestId('review-diff-button')).toBeNull();
      await waitFor(() => expect(save).toBeDefined());
      delete answers['/progress'];
      await act(async () => save(response({ ok: true })));
      await waitFor(() => expect(screen.queryByText(/Not saved yet/)).toBeNull());
      await run.emit([{ state: 'SUCCESS', stepName: 'Task Complete', message: 'Proposed it.' }]);
      await run.close();
      await waitFor(() => expect(outcome()).toContain('Awaiting review'));
    });

    it.each([
      [true, 'unconfirmed'],
      [false, 'locked'],
    ])('shows an approval without a result as unconfirmed (yours: %s)', async (yours) => {
      const change = { ...past.changeSet!, status: 'applying', decidedByYou: yours };
      const open = saved({ status: 'awaiting_review', changeSet: change, changeSets: [change] });
      serverTasks = [open];
      answers['/agent/tasks/created-task'] = () => response({ task: open });
      answers[RECONCILE] = () => response({ ok: true, task: open });
      await mount({ workspaceId: workspace, onReviewDiff: vi.fn() });
      fireEvent.click(screen.getByTestId('agent-history-tab'));
      const item = await screen.findByTestId('history-task-item');
      await act(async () => fireEvent.click(item));
      expect(screen.getByTestId('agent-review-card').textContent).toContain('Result not confirmed');
      // Only the computer that got the approval can settle it.
      expect(sent(RECONCILE)).toHaveLength(yours ? 1 : 0);
      expect(Boolean(screen.queryByTestId('review-diff-button'))).toBe(yours);
      await act(async () => {});
    });
  });

  it('uses the configured API origin for history requests', async () => {
    vi.stubEnv('VITE_API_URL', 'https://co-vibe-api.workers.dev/');
    try {
      await mount({ workspaceId: workspace });
      await waitFor(() =>
        expect(
          calls.some(
            (call) =>
              call.url === 'https://co-vibe-api.workers.dev/api/v1/workspaces/ws-test/agent/tasks'
          )
        ).toBe(true)
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
