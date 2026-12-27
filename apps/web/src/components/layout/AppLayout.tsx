import React, { useState, useEffect, useMemo, useCallback, useRef, useLayoutEffect } from 'react';
import './workspace.css';
import { ProjectIcon } from '../../features/projects/ProjectIcon.js';
import { useWorkspaceLayout } from './useWorkspaceLayout.js';
import { TopBar } from './TopBar.js';
import {
  useRuntimeConnection,
  connectionLabels,
} from '../../features/runtime/useRuntimeConnection.js';
import { RuntimeConnectionDialog } from '../../features/runtime/RuntimeConnectionDialog.js';
import { Sidebar } from './Sidebar.js';
import { EditorPane, type CodeActionTriggerPayload } from './EditorPane.js';
import {
  AgentPanel,
  type VisualAttachment,
  type CodeSnippetAttachment,
} from '../../features/agent/AgentPanel.js';
import { TerminalPane } from './TerminalPane.js';
import { clampSize } from './ResizeHandle.js';
import { useTerminalStore } from '../../features/terminal/useTerminalStore.js';
import { executeCommand } from '../../features/terminal/executeCommand.js';
import { HtmlPreview, PreviewUnavailable } from '../../features/preview/HtmlPreview.js';
import type { ReviewOutcome } from '../../features/agent/agentHistory.js';
import { getEditorModel } from '../../features/editor/editorModels.js';
import { useEditorStore } from '../../features/editor/useEditorStore.js';
import { useFiles, flattenFileTree } from '../../features/editor/useFiles.js';
import { DiffReviewModal, type DiffData } from '../../features/changeset/DiffReviewModal.js';
import { QuickOpenModal } from '../../features/editor/QuickOpenModal.js';
import { useOptionalNotification } from '../../context/NotificationContext.js';
import type { DiagnosticItem } from '../../features/editor/useDiagnosticsStore.js';
import { RUNTIME_URL, fetchRuntime } from '../../lib/runtimeConfig.js';
import { apiUrl } from '../../lib/apiConfig.js';
import { useAuth } from '../../features/auth/useAuth.js';
import type { ReviewContext, ReviewSelection } from '../../features/changeset/reviewModel.js';
import {
  prepareReviewFiles,
  refreshApprovedFiles,
} from '../../features/changeset/reviewEditorSync.js';
import {
  emptyCollaboration,
  type CollaborationSnapshot,
} from '../../features/collaboration/presence.js';
import { signedInName } from '../../features/collaboration/PresencePanel.js';
import { normalizeWorkspaceId } from '@co-vibe/protocol';
import { useWorkspaceAccess } from '../../features/collaboration/useWorkspaceAccess.js';
import { nextReset } from '../../features/collaboration/unsavedCopy.js';

const DEFAULT_SIDEBAR_WIDTH = 240;
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 480;

const DEFAULT_AGENT_WIDTH = 350;
const AGENT_MIN_WIDTH = 280;
const AGENT_MAX_WIDTH = 520;

const DEFAULT_TERMINAL_HEIGHT = 220;
const TERMINAL_MIN_HEIGHT = 140;
const TERMINAL_MAX_HEIGHT = 520;

const TOPBAR_HEIGHT = 48;
const MIN_WORKSPACE_BODY_HEIGHT = 160;
const MIN_EDITOR_WIDTH = 420;
const MIN_PREVIEW_WIDTH = 280;
const DEFAULT_PREVIEW_WIDTH = 440;
const isHtml = (path: string | null | undefined): boolean => /\.html?$/i.test(path ?? '');

interface AppLayoutProps {
  projectId?: string | null;
  workspaceId?: string | null;
  workspaceName?: string | null;
  branchName?: string | null;
  initialSidebarOpen?: boolean;
  initialTerminalOpen?: boolean;
  initialAgentOpen?: boolean;
  onBackToDashboard?: () => void;
}

/** Whether the text of a `package.json` lists tsx, which also runs what Node.js cannot. */
function listsTsx(packageJson: string): boolean {
  const { dependencies, devDependencies } = JSON.parse(packageJson);
  return Boolean(dependencies?.tsx || devDependencies?.tsx);
}

export function AppLayout(props: AppLayoutProps) {
  const { user } = useAuth();
  // Rooms, runtime grants and local history are all keyed on this value.
  const workspaceId = props.workspaceId && normalizeWorkspaceId(props.workspaceId);
  return (
    <WorkspaceLayout
      key={JSON.stringify([user?.id, props.projectId, workspaceId])}
      ownerId={user?.id}
      {...props}
      workspaceId={workspaceId}
    />
  );
}

const WorkspaceLayout: React.FC<AppLayoutProps & { ownerId?: string }> = ({
  ownerId,
  projectId,
  workspaceId,
  workspaceName,
  branchName,
  initialSidebarOpen,
  initialTerminalOpen,
  initialAgentOpen,
  onBackToDashboard,
}) => {
  const { session, user } = useAuth();
  const access = useWorkspaceAccess(projectId, workspaceId, session?.access_token, ownerId);
  const readOnly = access.readOnly;
  const identity = { name: signedInName(user), color: '', userId: ownerId, role: access.role };
  const runtimeConnection = useRuntimeConnection(
    readOnly ? undefined : workspaceId,
    session?.access_token,
    ownerId
  );
  const runtime = { ...runtimeConnection, canPair: !readOnly && runtimeConnection.canPair };
  const runtimeStatus = runtime.status.status;
  useLayoutEffect(() => {
    if (ownerId && workspaceId)
      useTerminalStore.getState().activateScope(JSON.stringify([ownerId, workspaceId]));
  }, [ownerId, workspaceId]);
  const [liveBranchName, setLiveBranchName] = useState<string | null>(branchName ?? null);
  const [isGitDirty, setIsGitDirty] = useState(false);
  const layoutRef = useRef<HTMLDivElement>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 800,
  }));

  useEffect(() => {
    const updateSize = () => {
      const el = layoutRef.current;
      const width =
        el && el.clientWidth > 0
          ? el.clientWidth
          : window.innerWidth > 0
            ? window.innerWidth
            : 1280;
      const height =
        el && el.clientHeight > 0
          ? el.clientHeight
          : window.innerHeight > 0
            ? window.innerHeight
            : 800;
      setViewportSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height }
      );
    };

    updateSize();
    window.addEventListener('resize', updateSize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && layoutRef.current) {
      observer = new ResizeObserver(updateSize);
      observer.observe(layoutRef.current);
    }

    return () => {
      window.removeEventListener('resize', updateSize);
      observer?.disconnect();
    };
  }, []);

  const layout = useWorkspaceLayout(ownerId, viewportSize.width, viewportSize.height, {
    ...(initialSidebarOpen !== undefined && { side: initialSidebarOpen }),
    ...(initialAgentOpen !== undefined && { agent: initialAgentOpen }),
    ...(initialTerminalOpen !== undefined && { terminal: initialTerminalOpen }),
  });
  const { sidebarWidth, agentWidth, terminalHeight, previewWidth } = layout.prefs;
  const isAgentOpen = layout.visible('agent');
  const sideNeedsRoom =
    layout.band === 'narrow' &&
    viewportSize.width < MIN_EDITOR_WIDTH + 48 + sidebarWidth + agentWidth;
  const isSidebarOpen = layout.visible('side') && !(isAgentOpen && sideNeedsRoom);
  const isTerminalOpen = layout.visible('terminal');
  const setIsTerminalOpen = useCallback(
    (open: boolean) => layout.show('terminal', open),
    [layout.show]
  );
  const setIsAgentOpen = useCallback((open: boolean) => layout.show('agent', open), [layout.show]);
  const setIsSidebarOpen = (open: boolean) => {
    if (open && sideNeedsRoom) layout.show('agent', false);
    layout.show('side', open);
  };
  const setSidebarWidth = (n: number) => layout.resize('sidebarWidth', n);
  const setAgentWidth = (n: number) => layout.resize('agentWidth', n);
  const setTerminalHeight = (n: number) => layout.resize('terminalHeight', n);
  const [activity, setActivity] = useState<'files' | 'git' | 'people'>('files');
  const [collaboration, setCollaboration] = useState<CollaborationSnapshot>(emptyCollaboration);
  const [reconnect, setReconnect] = useState(0);
  const retryCollaboration = () => {
    access.retry();
    setReconnect((n) => n + 1);
  };
  const previousConnection = useRef(collaboration.state);
  const hasConnected = useRef(false);
  useEffect(() => {
    if (collaboration.state === 'connected' && previousConnection.current !== 'connected') {
      if (hasConnected.current && access.state === 'verified') access.retry();
      hasConnected.current = true;
    }
    previousConnection.current = collaboration.state;
  }, [collaboration.state, access.state, access.retry]);
  const { accessDenied } = collaboration;
  useEffect(() => {
    // The room enforces the current role. Reading it again switches this view to match.
    if (accessDenied) access.retry();
  }, [accessDenied, access.retry]);
  const shownCollaboration =
    access.state === 'checking'
      ? { ...emptyCollaboration, state: 'connecting' as const }
      : !access.roomAllowed
        ? { ...emptyCollaboration, state: 'failed' as const }
        : collaboration;
  const [gitSummary, setGitSummary] = useState<string | null>(null);
  function selectActivity(next: typeof activity) {
    setIsSidebarOpen(activity !== next || !isSidebarOpen);
    setActivity(next);
  }
  const { activeFilePath, openFiles, openFile, saveActiveFile } = useEditorStore();
  const { fileTree, fetchTree, getFileContent } = useFiles(workspaceId);
  const flattenedFiles = useMemo(
    () => (readOnly ? shownCollaboration.sharedFiles : flattenFileTree(fileTree)),
    [fileTree, readOnly, shownCollaboration.sharedFiles]
  );
  const openableFiles = useMemo(
    () => [...new Set([...flattenedFiles, ...shownCollaboration.sharedFiles])],
    [flattenedFiles, shownCollaboration.sharedFiles]
  );

  useEffect(() => {
    setLiveBranchName(branchName ?? null);
    setGitSummary(null);
  }, [branchName, workspaceId]);

  useEffect(() => {
    if (!workspaceId || !session?.access_token || !access.roomAllowed) {
      setIsGitDirty(false);
      setGitSummary(null);
      return;
    }
    const controller = new AbortController();
    fetch(apiUrl(`/api/v1/workspaces/${workspaceId}/status`), {
      headers: { Authorization: `Bearer ${session.access_token}` },
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            status?: {
              branch?: string;
              modified?: unknown[];
              staged?: unknown[];
              untracked?: unknown[];
            };
          } | null
        ) => {
          if (!data?.status) return;
          if (typeof data.status.branch === 'string' && data.status.branch.trim()) {
            setLiveBranchName(data.status.branch.trim());
          }
          const dirty = Boolean(
            (Array.isArray(data.status.modified) && data.status.modified.length > 0) ||
            (Array.isArray(data.status.staged) && data.status.staged.length > 0) ||
            (Array.isArray(data.status.untracked) && data.status.untracked.length > 0)
          );
          setIsGitDirty(dirty);
          setGitSummary(dirty ? 'Uncommitted changes' : 'Working tree clean');
        }
      )
      .catch(() => {
        // Ignore offline/unpaired git status fetch errors
      });

    return () => controller.abort();
  }, [workspaceId, session?.access_token, runtimeStatus, access.roomAllowed]);

  useEffect(() => {
    if (!readOnly) fetchTree();
  }, [fetchTree, runtimeStatus, readOnly]);
  const notificationContext = useOptionalNotification();
  const notify = notificationContext?.showNotification;
  const dismissNotice = notificationContext?.dismissNotification;
  const saveFailed = Boolean(collaboration.saveFailed);
  const { saveLimit, copyKept } = collaboration;
  useEffect(() => {
    if ((!saveFailed && !saveLimit) || !notify) return;
    const time = nextReset().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const message = !saveFailed
      ? `Shared edits can soon no longer be saved today: most of the daily limit of the project owner is used. They are saved every few seconds until then. The limit starts again at ${time}.`
      : (saveLimit === 'reached'
          ? `New shared edits are not saved on the server, because the daily limit of the project owner is reached. It starts again at ${time}. `
          : 'Recent shared edits are not saved on the server. ') +
        (copyKept
          ? 'This browser keeps a copy and sends it when saving works again and this workspace is open. Do not clear the browser data until then.'
          : 'Keep this workspace open, and save your files to keep a local copy.');
    const id = notify(message, saveFailed ? 'error' : 'warning', 0);
    return () => dismissNotice?.(id);
  }, [saveFailed, saveLimit, copyKept, notify, dismissNotice]);
  const noAccess = Boolean(projectId && session) && access.state === 'denied';
  useEffect(() => {
    if (!noAccess || !notify) return;
    const id = notify(
      'You do not have access to this project any more. Ask its owner, or go back to your projects.',
      'error',
      0
    );
    return () => dismissNotice?.(id);
  }, [noAccess, notify, dismissNotice]);
  const [activeDiff, setActiveDiff] = useState<DiffData | null>(null);
  const [reviewContext, setReviewContext] = useState<ReviewContext>();
  const reviewSelections = useRef(new Map<string, ReviewSelection>());
  const reviewFiles = useRef<Awaited<ReturnType<typeof prepareReviewFiles>>>([]);
  const [agentReviewOutcome, setAgentReviewOutcome] = useState<ReviewOutcome | null>(null);
  const [isQuickOpen, setIsQuickOpen] = useState(false);

  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [previewFilePath, setPreviewFilePath] = useState<string | null>(null);
  const previewVisible =
    isPreviewOpen &&
    (layout.band !== 'mobile' || !(isSidebarOpen || isAgentOpen || isTerminalOpen));
  const canPreview = isHtml(activeFilePath) || Boolean(previewFilePath);
  useLayoutEffect(() => {
    const editor = layoutRef.current?.querySelector<HTMLElement>('[data-testid="editor-pane"]');
    if (!editor) return;
    editor.inert = previewVisible && layout.band === 'mobile';
    return () => {
      editor.inert = false;
    };
  }, [previewVisible, layout.band]);
  const [attachedSnapshot, setAttachedSnapshot] = useState<VisualAttachment | null>(null);
  const [attachedSnippet, setAttachedSnippet] = useState<CodeSnippetAttachment | null>(null);
  const [agentInitialPrompt, setAgentInitialPrompt] = useState<string | undefined>(undefined);
  const [agentAutoExecute, setAgentAutoExecute] = useState(false);
  const [agentRequestId, setAgentRequestId] = useState(0);

  const runCommand = useCallback(
    async (
      cmd: string,
      args: string[],
      label: string,
      type: 'terminal' | 'tests' = 'terminal',
      targetSessionIdOverride?: string
    ): Promise<number | null> => {
      if (readOnly) return null;
      const store = useTerminalStore.getState();
      if (type === 'tests' && store.sessions.some((s) => s.runType === 'tests' && s.isRunning)) {
        store.setDrawerTab('tests');
        setIsTerminalOpen(true);
        return null;
      }
      const targetId =
        targetSessionIdOverride ??
        (type === 'tests' ? store.activeTestSessionId : store.activeSessionId);
      const existing = store.sessions.find(
        (s) => s.id === targetId && s.runType === type && !s.isRunning
      );
      const id = existing?.id ?? store.createSession(label, type);
      store.setSessionTitle(id, label);
      store.setActiveSession(id);
      store.setDrawerTab(type);
      setIsTerminalOpen(true);
      const exitCode = await executeCommand(id, cmd, args, workspaceId);
      // The sandbox contains Node.js. Other languages need an image that has them.
      if (exitCode === 126 || exitCode === 127)
        store.appendLine(id, {
          stream: 'system',
          chunk: `[Note] "${cmd}" is probably not installed in the sandbox. The runtime setting SANDBOX_DOCKER_IMAGE selects an image that contains it.\n`,
        });
      return exitCode;
    },
    [workspaceId, readOnly, setIsTerminalOpen]
  );

  const handleSendInput = useCallback(
    async (input: string, sessionId?: string) => {
      if (readOnly) return;
      const { sessions, activeSessionId, appendLine } = useTerminalStore.getState();
      const targetId = sessionId ?? activeSessionId;
      const session = sessions.find((s) => s.id === targetId);
      if (!session?.executionId || !session.isRunning) return;
      const executionId = session.executionId;
      const current = () =>
        useTerminalStore.getState().sessions.find((s) => s.id === targetId)?.executionId ===
        executionId;
      try {
        const response = await fetchRuntime(
          '/api/v1/exec/' + encodeURIComponent(executionId) + '/stdin',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ input }),
          },
          session.workspaceId || workspaceId || undefined
        );
        if (!response.ok) throw new Error('Runtime rejected stdin (' + response.status + ').');
        if (current()) appendLine(targetId, { stream: 'stdout', chunk: input + '\n' });
      } catch (error) {
        if (current())
          appendLine(targetId, {
            stream: 'system',
            chunk:
              '[Error] ' +
              (error instanceof Error ? error.message : 'Unable to send input.') +
              '\n',
          });
        throw error;
      }
    },
    [workspaceId, readOnly]
  );

  const readPreviewSource = useCallback(async () => {
    const path = previewFilePath;
    if (!path || !access.roomAllowed) throw new PreviewUnavailable('Open an available HTML file.');
    const readModel = () => {
      const store = useEditorStore.getState();
      if (store.files[path]?.state !== 'ready') return undefined;
      const model = getEditorModel(path);
      return model && !model.isDisposed() ? model.getValue() : undefined;
    };
    const current = readModel();
    if (current !== undefined) return current;
    if (readOnly)
      throw new PreviewUnavailable('Wait for the shared HTML file to synchronize, then reload.');
    let html: string;
    try {
      html = await getFileContent(path);
    } catch (reason) {
      if (reason instanceof TypeError)
        throw new PreviewUnavailable(
          'Unable to reach the HTML source. Check the local runtime connection, then retry.'
        );
      throw reason;
    }
    if (typeof html !== 'string') throw new Error('The runtime did not return HTML source.');
    return readModel() ?? html;
  }, [previewFilePath, access.roomAllowed, readOnly, getFileContent]);

  const handleCaptureSnapshot = useCallback(
    (snapshot: { base64: string; filePath: string }) => {
      setAttachedSnapshot({ ...snapshot, mimeType: 'image/png' });
      setIsAgentOpen(true);
    },
    [setIsAgentOpen]
  );

  const openPreview = useCallback(
    (path: string) => {
      setPreviewFilePath(path);
      setIsPreviewOpen(true);
      if (layout.band === 'mobile') layout.show('side', false);
    },
    [layout.band, layout.show]
  );

  const handleTogglePreview = () => {
    if (previewVisible) {
      setIsPreviewOpen(false);
      return;
    }
    const path =
      isPreviewOpen && previewFilePath
        ? previewFilePath
        : isHtml(activeFilePath)
          ? activeFilePath
          : previewFilePath;
    if (path) openPreview(path);
  };

  const handleRunProject = useCallback(async () => {
    if (readOnly) return;
    // Auto-save the active file before running so we execute the latest code
    if (saveActiveFile && (await saveActiveFile()) === false) {
      notify?.('Your latest changes could not be saved, so the file was not run.', 'error');
      return;
    }

    if (activeFilePath) {
      if (isHtml(activeFilePath)) {
        openPreview(activeFilePath);
        return;
      }
      const fileLabel = activeFilePath.split('/').pop() || activeFilePath;
      if (activeFilePath.endsWith('.ts') || activeFilePath.endsWith('.tsx')) {
        // Nothing can be downloaded in the sandbox. Node.js runs TypeScript itself, but not JSX.
        const useTsx =
          activeFilePath.endsWith('.tsx') ||
          (await getFileContent('package.json')
            .then(listsTsx)
            .catch(() => false));
        if (useTsx) runCommand('npx', ['--offline', 'tsx', activeFilePath], `Run: ${fileLabel}`);
        else
          runCommand('node', ['--experimental-strip-types', activeFilePath], `Run: ${fileLabel}`);
      } else if (activeFilePath.endsWith('.js') || activeFilePath.endsWith('.jsx')) {
        runCommand('node', [activeFilePath], `Run: ${fileLabel}`);
      } else if (activeFilePath.endsWith('.py')) {
        runCommand('python', [activeFilePath], `Run: ${fileLabel}`);
      } else if (activeFilePath.endsWith('.sh')) {
        runCommand('bash', [activeFilePath], `Run: ${fileLabel}`);
      } else if (activeFilePath.endsWith('.go')) {
        runCommand('go', ['run', activeFilePath], `Run: ${fileLabel}`);
      } else if (activeFilePath.endsWith('.rs')) {
        runCommand('cargo', ['run'], 'cargo run');
      } else if (activeFilePath.endsWith('.c')) {
        const exitCode = await runCommand(
          'gcc',
          [activeFilePath, '-o', 'main.exe'],
          `Run: ${fileLabel}`
        );
        if (exitCode === 0) {
          const sessionId = useTerminalStore.getState().activeSessionId;
          runCommand('./main.exe', [], `Run: ${fileLabel}`, 'terminal', sessionId);
        }
      } else if (activeFilePath.endsWith('.cpp')) {
        const exitCode = await runCommand(
          'g++',
          [activeFilePath, '-o', 'main.exe'],
          `Run: ${fileLabel}`
        );
        if (exitCode === 0) {
          const sessionId = useTerminalStore.getState().activeSessionId;
          runCommand('./main.exe', [], `Run: ${fileLabel}`, 'terminal', sessionId);
        }
      } else {
        runCommand('npm', ['run', 'dev'], 'npm run dev');
      }
    } else {
      runCommand('npm', ['run', 'dev'], 'npm run dev');
    }
  }, [runCommand, activeFilePath, saveActiveFile, openPreview, readOnly, notify, getFileContent]);

  const handleRunTests = useCallback(() => {
    runCommand('npm', ['test'], 'npm test', 'tests');
  }, [runCommand]);

  // Wire Monaco Inline Action trigger to Agent Panel
  const handleTriggerCodeAction = useCallback(
    ({ snippet, prompt, actionType }: CodeActionTriggerPayload) => {
      setIsAgentOpen(true);
      setAttachedSnippet(snippet);
      setAgentInitialPrompt(prompt);
      setAgentAutoExecute(true);
      setAgentRequestId((id) => id + 1);
    },
    []
  );

  // Navigate to file and focus Monaco on error line/column
  const handleNavigateToFile = useCallback((filePath: string, line: number, column: number) => {
    useEditorStore.getState().navigateToPosition(filePath, line, column);
  }, []);

  // 1-Click Fix with AI: formats prompt, attaches snippet context, and dispatches to autonomous agent
  const handleFixWithAI = useCallback(
    async (diagnostic: DiagnosticItem) => {
      if (readOnly || !diagnostic.filePath || !diagnostic.message.trim()) return;
      setIsAgentOpen(true);

      const codeStr = diagnostic.code ? ' (' + diagnostic.code + ')' : '';
      const promptText =
        'Fix the following ' +
        (diagnostic.source || 'editor') +
        ' diagnostic in ' +
        diagnostic.filePath +
        ' at line ' +
        diagnostic.startLineNumber +
        ', column ' +
        diagnostic.startColumn +
        ':\n' +
        diagnostic.severity +
        ': ' +
        diagnostic.message +
        codeStr;

      // Extract code snippet around the error
      let snippetCode = '';
      try {
        const { activeFilePath, getActiveContent } = useEditorStore.getState();
        let content = '';
        if (activeFilePath === diagnostic.filePath && getActiveContent) {
          content = getActiveContent() || '';
        }
        if (!content && getFileContent) {
          content = await getFileContent(diagnostic.filePath);
        }
        if (content) {
          const lines = content.split('\n');
          const start = Math.max(0, diagnostic.startLineNumber - 1);
          const end = Math.min(lines.length, Math.max(start + 1, diagnostic.endLineNumber));
          snippetCode = lines.slice(start, end).join('\n');
        }
      } catch {
        // Fallback gracefully without snippet
      }

      const snippet: CodeSnippetAttachment = {
        filePath: diagnostic.filePath,
        startLine: diagnostic.startLineNumber,
        endLine: diagnostic.endLineNumber,
        code: snippetCode,
      };

      setAttachedSnippet(snippet);
      setAgentInitialPrompt(
        snippetCode
          ? promptText
          : promptText + '\nSource snippet unavailable; inspect the file before proposing changes.'
      );
      setAgentAutoExecute(true);
      setAgentRequestId((id) => id + 1);
    },
    [getFileContent, readOnly]
  );

  // 1-Click Fix for runtime errors streamed in the TerminalPane
  const handleFixTerminalError = useCallback((errorOutput: string) => {
    setIsAgentOpen(true);
    const promptText = `Fix the following runtime error from the terminal execution:\n\`\`\`\n${errorOutput.trim()}\n\`\`\``;

    const { activeFilePath, getActiveContent } = useEditorStore.getState();
    let snippet: CodeSnippetAttachment | null = null;
    if (activeFilePath && getActiveContent) {
      const content = getActiveContent() || '';
      snippet = {
        filePath: activeFilePath,
        startLine: 1,
        endLine: Math.max(1, content.split('\n').length),
        code: content,
      };
    }

    setAttachedSnippet(snippet);
    setAgentInitialPrompt(promptText);
    setAgentAutoExecute(true);
    setAgentRequestId((id) => id + 1);
  }, []);

  // Global shortcut: Ctrl+P / Cmd+P or Cmd+K opens Quick Open; Ctrl+Shift+` opens a new terminal session
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const isP = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p';
      const isCmdK =
        e.metaKey &&
        e.key.toLowerCase() === 'k' &&
        !(e.target instanceof Element && e.target.closest('.monaco-editor'));
      if (isP || isCmdK) {
        e.preventDefault();
        e.stopPropagation();
        setIsQuickOpen((prev) => !prev);
      }
      const isNewTerminal = e.ctrlKey && e.shiftKey && (e.key === '`' || e.code === 'Backquote');
      if (isNewTerminal && !readOnly) {
        e.preventDefault();
        e.stopPropagation();
        setIsTerminalOpen(true);
        useTerminalStore.getState().createSession();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown, true);
    };
  }, [readOnly]);

  const minEditorWidth =
    viewportSize.width >= 900
      ? previewVisible
        ? 320
        : MIN_EDITOR_WIDTH
      : Math.max(120, Math.floor(viewportSize.width * 0.35));
  const availableSideWidth = Math.max(
    0,
    layout.band === 'mobile'
      ? viewportSize.width - 52
      : viewportSize.width - minEditorWidth - 48 - (previewVisible ? MIN_PREVIEW_WIDTH : 0)
  );

  const sidebarMinBound = Math.min(
    SIDEBAR_MIN_WIDTH,
    Math.max(100, Math.floor(availableSideWidth * 0.4))
  );
  const agentMinBound = Math.min(
    AGENT_MIN_WIDTH,
    Math.max(140, Math.floor(availableSideWidth * 0.5))
  );

  let effectiveSidebarWidth = isSidebarOpen
    ? clampSize(sidebarWidth, sidebarMinBound, SIDEBAR_MAX_WIDTH)
    : 0;
  let effectiveAgentWidth = isAgentOpen ? clampSize(agentWidth, agentMinBound, AGENT_MAX_WIDTH) : 0;

  if (
    isSidebarOpen &&
    isAgentOpen &&
    effectiveSidebarWidth + effectiveAgentWidth > availableSideWidth
  ) {
    const totalRequested = effectiveSidebarWidth + effectiveAgentWidth;
    const ratio = availableSideWidth / Math.max(1, totalRequested);
    effectiveSidebarWidth = Math.max(
      Math.min(sidebarMinBound, Math.floor(availableSideWidth * 0.45)),
      Math.floor(effectiveSidebarWidth * ratio)
    );
    effectiveAgentWidth = Math.max(0, availableSideWidth - effectiveSidebarWidth);
  } else if (isSidebarOpen && effectiveSidebarWidth > availableSideWidth) {
    effectiveSidebarWidth = Math.max(0, availableSideWidth);
  } else if (isAgentOpen && effectiveAgentWidth > availableSideWidth) {
    effectiveAgentWidth = Math.max(0, availableSideWidth);
  }

  const sidebarMaxBound = Math.max(
    sidebarMinBound,
    Math.min(SIDEBAR_MAX_WIDTH, availableSideWidth - (isAgentOpen ? effectiveAgentWidth : 0))
  );
  const agentMaxBound = Math.max(
    agentMinBound,
    Math.min(AGENT_MAX_WIDTH, availableSideWidth - (isSidebarOpen ? effectiveSidebarWidth : 0))
  );

  const previewMaxWidth = Math.max(
    MIN_PREVIEW_WIDTH,
    viewportSize.width - 48 - minEditorWidth - effectiveSidebarWidth - effectiveAgentWidth
  );
  const effectivePreviewWidth = clampSize(previewWidth, MIN_PREVIEW_WIDTH, previewMaxWidth);

  const availableBodyHeight = Math.max(200, viewportSize.height - TOPBAR_HEIGHT - 24);
  const terminalMaxBound = Math.max(
    100,
    Math.min(
      TERMINAL_MAX_HEIGHT,
      layout.band === 'mobile'
        ? availableBodyHeight
        : availableBodyHeight - MIN_WORKSPACE_BODY_HEIGHT
    )
  );
  const terminalMinBound = Math.min(TERMINAL_MIN_HEIGHT, terminalMaxBound);
  const effectiveTerminalHeight = clampSize(terminalHeight, terminalMinBound, terminalMaxBound);

  return (
    <div
      className="workspace-shell"
      onKeyDown={(event) => {
        if (
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          layout.band !== 'mobile' ||
          isQuickOpen ||
          activeDiff
        )
          return;
        const trigger = event.currentTarget.querySelector<HTMLButtonElement>(
          '.ws-rail button[aria-pressed="true"]'
        );
        if (!trigger) return;
        event.preventDefault();
        trigger.click();
        trigger.focus();
      }}
      data-band={layout.band}
      ref={layoutRef}
      data-testid="app-layout"
      style={{
        width: '100vw',
        height: '100dvh',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--bg-app)',
        color: 'var(--text-primary)',
        overflow: 'hidden',
      }}
    >
      {/* Top Header Toolbar */}
      <TopBar
        collaboration={shownCollaboration}
        identity={identity}
        onRetryCollaboration={retryCollaboration}
        readOnly={readOnly}
        onResetLayout={layout.reset}
        onShowPeople={() => {
          setActivity('people');
          setIsSidebarOpen(true);
        }}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
        isTerminalOpen={isTerminalOpen}
        onToggleTerminal={() => setIsTerminalOpen(!isTerminalOpen)}
        isAgentOpen={isAgentOpen}
        onToggleAgent={() => setIsAgentOpen(!isAgentOpen)}
        isPreviewOpen={previewVisible}
        hasPreview={Boolean(previewFilePath)}
        onTogglePreview={access.roomAllowed ? handleTogglePreview : undefined}
        activeFilePath={activeFilePath}
        workspaceName={workspaceName}
        runtime={runtime}
        branchName={liveBranchName}
        onBackToDashboard={
          onBackToDashboard
            ? () => {
                const store = useEditorStore.getState();
                if (Object.values(store.files).some((file) => file.saving)) return;
                if (
                  Object.values(store.files).some((file) => file.dirty) &&
                  !window.confirm('Leave the workspace with unsaved file changes?')
                )
                  return;
                useEditorStore.setState({
                  openFiles: [],
                  activeFilePath: null,
                  files: {},
                  pendingCursor: null,
                });
                onBackToDashboard();
              }
            : undefined
        }
        onRunProject={handleRunProject}
        onRunTests={handleRunTests}
        onOpenQuickOpen={() => setIsQuickOpen(true)}
      />

      {/* Main Content Area (Sidebar + Editor + Preview + Agent Panel) */}
      <div
        data-testid="workspace-main-row"
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'row',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        <nav className="ws-rail" aria-label="Workspace activities">
          <button
            title="File explorer"
            aria-label="File explorer"
            aria-pressed={isSidebarOpen && activity === 'files'}
            onClick={() => selectActivity('files')}
          >
            <ProjectIcon name="folder" />
          </button>
          <button title="Find a file" aria-label="Find a file" onClick={() => setIsQuickOpen(true)}>
            <ProjectIcon name="search" />
          </button>
          <button
            title="Source control"
            aria-label="Source control"
            aria-pressed={isSidebarOpen && activity === 'git'}
            onClick={() => selectActivity('git')}
          >
            <ProjectIcon name="code" />
          </button>
          <button
            title="Collaborators"
            aria-label="Collaborators"
            aria-pressed={isSidebarOpen && activity === 'people'}
            onClick={() => selectActivity('people')}
          >
            <ProjectIcon name="people" />
            <span className="cv-rail-count" aria-hidden="true">
              {shownCollaboration.participants.length}
            </span>
          </button>
          <button
            title="Assistant"
            aria-label="Assistant"
            aria-pressed={isAgentOpen}
            onClick={() => setIsAgentOpen(!isAgentOpen)}
          >
            <ProjectIcon name="bolt" />
          </button>
          <button
            title="Terminal drawer"
            aria-label="Terminal drawer"
            aria-pressed={isTerminalOpen}
            onClick={() => setIsTerminalOpen(!isTerminalOpen)}
          >
            <ProjectIcon name="chevron" />
          </button>
          {layout.band === 'mobile' && canPreview && access.roomAllowed && (
            <button
              title="HTML preview"
              aria-label="HTML preview"
              aria-pressed={previewVisible}
              onClick={handleTogglePreview}
            >
              <ProjectIcon name="preview" />
            </button>
          )}
          <button
            className={'rt-rail rt-' + runtime.state}
            title={'Runtime ' + connectionLabels[runtime.state]}
            aria-label="Runtime connection"
            onClick={runtime.open}
          >
            <ProjectIcon name="cube" />
            <span className="rt-state-dot" />
          </button>
        </nav>
        {/* Left Explorer Sidebar */}
        <Sidebar
          isOpen={isSidebarOpen}
          activity={activity}
          collaboration={shownCollaboration}
          identity={identity}
          onRetryCollaboration={retryCollaboration}
          accessState={access.state}
          readOnly={readOnly}
          sharedFiles={shownCollaboration.sharedFiles}
          gitSummary={gitSummary}
          branch={liveBranchName}
          workspaceId={workspaceId}
          workspaceName={workspaceName}
          width={effectiveSidebarWidth}
          minWidth={sidebarMinBound}
          maxWidth={sidebarMaxBound}
          onResize={setSidebarWidth}
          onResetWidth={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
        />

        {/* Central Editor Surface */}
        <EditorPane
          onOpenQuickOpen={() => setIsQuickOpen(true)}
          onOpenExplorer={() => {
            setActivity('files');
            setIsSidebarOpen(true);
          }}
          onPresence={setCollaboration}
          connectionState={shownCollaboration.state}
          role={access.role}
          roomAllowed={access.roomAllowed}
          reconnect={reconnect}
          readOnly={readOnly}
          onRetryCollaboration={retryCollaboration}
          runtimeStatus={connectionLabels[runtime.state]}
          onOpenRuntime={runtime.open}
          workspaceId={workspaceId}
          branchName={liveBranchName}
          isGitDirty={isGitDirty}
          onTriggerCodeAction={readOnly ? undefined : handleTriggerCodeAction}
        />

        {/* HTML Live Preview Pane */}
        {previewFilePath && access.roomAllowed && (
          <HtmlPreview
            key={JSON.stringify([previewFilePath, readOnly])}
            filePath={previewFilePath}
            visible={previewVisible}
            getContent={readPreviewSource}
            split={
              layout.band === 'mobile'
                ? undefined
                : {
                    currentSize: effectivePreviewWidth,
                    minSize: MIN_PREVIEW_WIDTH,
                    maxSize: previewMaxWidth,
                    onResize: (size) => layout.resize('previewWidth', size),
                    onReset: () => layout.resize('previewWidth', DEFAULT_PREVIEW_WIDTH),
                  }
            }
            onCaptureSnapshot={readOnly ? undefined : handleCaptureSnapshot}
            onClose={() => {
              setIsPreviewOpen(false);
              layoutRef.current
                ?.querySelector<HTMLButtonElement>(
                  layout.band === 'mobile'
                    ? '.ws-rail [aria-label="HTML preview"]'
                    : '[data-testid="preview-button"]'
                )
                ?.focus();
            }}
          />
        )}

        {/* Right AI Agent Drawer */}
        <AgentPanel
          isOpen={isAgentOpen}
          workspaceId={workspaceId}
          onClose={() => setIsAgentOpen(false)}
          onReviewDiff={(diff, context) => {
            setReviewContext(context);
            setActiveDiff(diff);
          }}
          reviewOutcome={agentReviewOutcome}
          historyAllowed={access.roomAllowed}
          autoRequestId={agentRequestId}
          attachedImage={attachedSnapshot}
          onClearAttachment={() => setAttachedSnapshot(null)}
          attachedSnippet={attachedSnippet}
          onClearSnippet={() => setAttachedSnippet(null)}
          initialPrompt={agentInitialPrompt}
          autoExecute={!readOnly && agentAutoExecute}
          readOnly={readOnly}
          width={effectiveAgentWidth}
          minWidth={agentMinBound}
          maxWidth={agentMaxBound}
          onResize={setAgentWidth}
          onResetWidth={() => setAgentWidth(DEFAULT_AGENT_WIDTH)}
        />
      </div>

      {runtime.opened && (
        <RuntimeConnectionDialog
          runtime={runtime}
          workspaceName={workspaceName}
          readOnly={readOnly}
        />
      )}

      {/* AI Agent Diff Review Modal */}
      {activeDiff && (
        <DiffReviewModal
          readOnly={readOnly}
          diffData={activeDiff}
          // The server saves the decision before it asks this user's runtime to act on it.
          runtimeUrl={reviewContext?.saved ? undefined : RUNTIME_URL}
          workspaceId={workspaceId}
          onClose={() => setActiveDiff(null)}
          accessToken={session?.access_token}
          context={reviewContext}
          initialSelection={reviewSelections.current.get(activeDiff.changeSetId)}
          onSelectionChange={(selection) =>
            reviewSelections.current.set(activeDiff.changeSetId, selection)
          }
          beforeApply={async (paths) => {
            if (readOnly || !workspaceId) return 'You do not have write access to this workspace.';
            try {
              reviewFiles.current = await prepareReviewFiles(paths, workspaceId);
            } catch (error) {
              return error instanceof Error
                ? error.message
                : 'Could not verify the affected files.';
            }
          }}
          onOpenFile={(path, line) => {
            useEditorStore.getState().navigateToPosition(path, line);
            setActiveDiff(null);
          }}
          onOutcome={async (outcome) => {
            setAgentReviewOutcome(outcome);
            if (outcome.status === 'accepted' && workspaceId) {
              const warnings = await refreshApprovedFiles(reviewFiles.current, workspaceId);
              await fetchTree();
              notificationContext?.showNotification(
                warnings.length
                  ? 'Changes applied. ' + warnings.join('; ')
                  : 'Applied changes to ' +
                      (outcome.affectedFiles?.join(', ') || activeDiff.filePath),
                warnings.length ? 'error' : 'success'
              );
              if (warnings.length) return 'Changes applied on disk. ' + warnings.join('. ') + '.';
            } else if (outcome.status === 'rejected') {
              notificationContext?.showNotification(
                'Rejected changes to ' + activeDiff.filePath,
                'info'
              );
            }
          }}
        />
      )}

      {/* Quick Open File Fuzzy Finder Modal */}
      <QuickOpenModal
        isOpen={isQuickOpen}
        onClose={() => setIsQuickOpen(false)}
        files={openableFiles}
        sharedOnly={readOnly}
        workspaceId={workspaceId}
      />

      {/* Bottom Terminal Drawer */}
      <TerminalPane
        isOpen={isTerminalOpen}
        onClose={() => setIsTerminalOpen(false)}
        readOnly={readOnly}
        onSendInput={readOnly ? undefined : handleSendInput}
        runtimeStatus={runtimeStatus}
        workspaceId={workspaceId}
        knownFiles={flattenedFiles}
        onReadTestConfig={getFileContent}
        onRunTests={readOnly ? undefined : handleRunTests}
        onRunCommand={
          readOnly
            ? undefined
            : (command, id) => {
                const [cmd, ...args] = command;
                return runCommand(cmd, args, command.join(' '), 'terminal', id);
              }
        }
        onNavigateToFile={handleNavigateToFile}
        onFixWithAI={readOnly ? undefined : handleFixWithAI}
        onFixTerminalError={readOnly ? undefined : handleFixTerminalError}
        height={effectiveTerminalHeight}
        minHeight={terminalMinBound}
        maxHeight={terminalMaxBound}
        onResize={setTerminalHeight}
        onResetHeight={() => setTerminalHeight(DEFAULT_TERMINAL_HEIGHT)}
      />
    </div>
  );
};

export default AppLayout;
