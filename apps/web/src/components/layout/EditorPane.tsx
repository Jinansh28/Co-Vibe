import React, { useState, useCallback, useEffect, useRef } from 'react';
import type { editor } from 'monaco-editor';
import type { Monaco } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import { MonacoEditor } from '../../features/editor/MonacoEditor.js';
import { getLanguageFromPath } from '../../features/editor/editorConfig.js';
import { useEditorStore } from '../../features/editor/useEditorStore.js';
import { getEditorModel } from '../../features/editor/editorModels.js';
import { ProjectIcon } from '../../features/projects/ProjectIcon.js';
import '../../features/editor/editor.css';
import { TabManager } from '../../features/editor/TabManager.js';
import { useAuth } from '../../features/auth/useAuth.js';
import { CollaborationBadge, signedInName } from '../../features/collaboration/PresencePanel.js';
import type {
  CollaborationSnapshot,
  CollaborationState,
} from '../../features/collaboration/presence.js';
import type {
  AccessState,
  WorkspaceRole,
} from '../../features/collaboration/useWorkspaceAccess.js';
import { useCollaboration } from '../../features/collaboration/useCollaboration.js';
import { useFiles } from '../../features/editor/useFiles.js';
import { InlineActionBubble } from '../../features/editor/InlineActionBubble.js';
import { useOptionalNotification } from '../../context/NotificationContext.js';
import type { CodeSnippetAttachment } from '../../features/agent/AgentPanel.js';
import { apiUrl } from '../../lib/apiConfig.js';

export interface CodeActionTriggerPayload {
  snippet: CodeSnippetAttachment;
  prompt: string;
  actionType?: 'explain' | 'refactor' | 'test' | 'custom';
}

export interface EditorPaneProps {
  onOpenQuickOpen?: () => void;
  onOpenExplorer?: () => void;
  onPresence?: (snapshot: CollaborationSnapshot) => void;
  role?: WorkspaceRole;
  connectionState?: CollaborationState;
  roomAllowed?: boolean;
  accessState?: AccessState;
  reconnect?: number;
  onRetryCollaboration?: () => void;
  runtimeStatus?: string;
  onOpenRuntime?: () => void;
  workspaceId?: string | null;
  branchName?: string | null;
  isGitDirty?: boolean;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string | undefined, ev: editor.IModelContentChangedEvent) => void;
  onMount?: (editor: editor.IStandaloneCodeEditor, monaco: Monaco) => void;
  readOnly?: boolean;
  onTriggerCodeAction?: (payload: CodeActionTriggerPayload) => void;
}

export const EditorPane: React.FC<EditorPaneProps> = ({
  workspaceId,
  onOpenQuickOpen,
  onOpenExplorer,
  onPresence,
  role,
  connectionState,
  roomAllowed = true,
  accessState,
  reconnect,
  onRetryCollaboration,
  runtimeStatus,
  onOpenRuntime,
  branchName,
  isGitDirty,
  value,
  defaultValue,
  onChange,
  onMount,
  readOnly = false,
  onTriggerCodeAction,
}) => {
  const rawStore = useEditorStore();
  const activeFilePath: string | null =
    typeof rawStore?.activeFilePath === 'string' ? rawStore.activeFilePath : null;
  const registerSaveHandler = rawStore?.registerSaveHandler;
  const registerGetActiveContent = rawStore?.registerGetActiveContent;
  const registerUpdateActiveContent = rawStore?.registerUpdateActiveContent;
  const fileStatus = activeFilePath ? rawStore.files?.[activeFilePath] : undefined;
  const [retry, setRetry] = useState(0);
  const [editorModel, setEditorModel] = useState<editor.ITextModel | null>(null);
  const ownedModels = useRef(new Set<editor.ITextModel>());

  const fileName = activeFilePath ? activeFilePath.split('/').pop() || activeFilePath : '';
  const language = activeFilePath ? getLanguageFromPath(activeFilePath) : 'plaintext';

  const displayLanguage = activeFilePath
    ? activeFilePath.endsWith('.tsx') || activeFilePath.endsWith('.jsx')
      ? 'TypeScript React'
      : language.charAt(0).toUpperCase() + language.slice(1)
    : '';

  const { user, session } = useAuth();
  const userState = {
    name: signedInName(user),
    color: '',
    userId: user?.id,
    role,
  };

  const notificationContext = useOptionalNotification();
  const [editorInstance, setEditorInstance] = useState<editor.IStandaloneCodeEditor | null>(null);
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const [cursorPosition, setCursorPosition] = useState<{ lineNumber: number; column: number }>({
    lineNumber: 1,
    column: 1,
  });
  const [fetchedBranch, setFetchedBranch] = useState<string | null>(null);
  const [fetchedDirty, setFetchedDirty] = useState(false);

  const pendingCursor = rawStore?.pendingCursor;
  const clearPendingCursor = rawStore?.clearPendingCursor;

  // React to pending cursor navigation (e.g. from ProblemsView jump to source)
  useEffect(() => {
    if (pendingCursor && editorInstance && activeFilePath === pendingCursor.filePath) {
      editorInstance.revealPositionInCenter({
        lineNumber: pendingCursor.line,
        column: pendingCursor.column,
      });
      editorInstance.setPosition({
        lineNumber: pendingCursor.line,
        column: pendingCursor.column,
      });
      editorInstance.focus();
      clearPendingCursor?.();
    }
  }, [pendingCursor, editorInstance, activeFilePath, clearPendingCursor]);

  const [inlineActionState, setInlineActionState] = useState<{
    visible: boolean;
    selectedText: string;
    startLine: number;
    endLine: number;
    filePath?: string;
    autofocus?: boolean;
    top: number;
    left: number;
  }>({
    visible: false,
    selectedText: '',
    startLine: 1,
    endLine: 1,
    top: 0,
    left: 0,
  });

  const collaboration = useCollaboration(
    workspaceId || '',
    activeFilePath,
    editorInstance,
    userState,
    onPresence,
    editorModel,
    retry,
    { roomAllowed, readOnly, reconnect, accessState }
  );

  const { saveFileContent } = useFiles(workspaceId);
  const saveFileContentRef = useRef(saveFileContent);
  useEffect(() => {
    saveFileContentRef.current = saveFileContent;
  }, [saveFileContent]);

  const saveHandlerRef = useRef<(() => Promise<boolean>) | null>(null);
  const saveFile = useCallback(
    async (path: string) => {
      if (readOnly) return false;
      const store = useEditorStore.getState();
      const model = getEditorModel(path);
      const status = store.files[path];
      if (!model || status?.state !== 'ready' || status.saving) return false;
      const snapshot = model.getValue();
      store.setFileStatus(path, { saving: true, error: undefined });
      try {
        await saveFileContentRef.current(path, snapshot);
        if (
          getEditorModel(path) === model &&
          !model.isDisposed() &&
          useEditorStore.getState().openFiles.includes(path)
        ) {
          store.setFileStatus(path, {
            savedContent: snapshot,
            dirty: model.getValue() !== snapshot,
            saving: false,
          });
        }
        return true;
      } catch {
        if (getEditorModel(path) === model && !model.isDisposed()) {
          store.setFileStatus(path, {
            saving: false,
            error: 'Could not save this file. Check the runtime connection and retry.',
          });
        }
        return false;
      }
    },
    [readOnly]
  );

  const performSave = useCallback(async () => {
    const path = useEditorStore.getState().activeFilePath;
    if (!path || (await saveFile(path))) return true;
    // A file without changes needs no save.
    return !useEditorStore.getState().files[path]?.dirty;
  }, [saveFile]);

  useEffect(() => {
    saveHandlerRef.current = performSave;
    registerSaveHandler?.(performSave);
    rawStore.registerFileSaver?.(saveFile);
    if (editorInstance) {
      registerGetActiveContent?.(() => editorInstance.getValue());
      registerUpdateActiveContent?.(
        readOnly ? null : (content) => editorInstance.setValue(content)
      );
    }
    return () => {
      registerSaveHandler?.(null);
      rawStore.registerFileSaver?.(null);
      registerGetActiveContent?.(null);
      registerUpdateActiveContent?.(null);
    };
  }, [
    performSave,
    saveFile,
    registerSaveHandler,
    rawStore.registerFileSaver,
    registerGetActiveContent,
    registerUpdateActiveContent,
    editorInstance,
    readOnly,
  ]);

  // The editor owns only the file models it actually displayed.
  useEffect(() => {
    if (!editorInstance) return;
    function trackModel() {
      const model = editorInstance!.getModel();
      setEditorModel(model);
      if (model?.uri) ownedModels.current.add(model);
    }
    trackModel();
    const subscription = editorInstance.onDidChangeModel?.(trackModel);
    return () => subscription?.dispose();
  }, [editorInstance]);

  useEffect(() => {
    const currentPaths = new Set(rawStore.openFiles || []);
    for (const model of ownedModels.current) {
      if (model.isDisposed()) {
        ownedModels.current.delete(model);
        continue;
      }
      if (!Array.from(currentPaths).some((path) => getEditorModel(path) === model)) {
        model.dispose();
        ownedModels.current.delete(model);
      }
    }
  }, [rawStore.openFiles]);

  useEffect(() => {
    const models = ownedModels.current;
    return () => {
      for (const model of models) if (!model.isDisposed()) model.dispose();
      if (models.size && typeof useEditorStore.setState === 'function')
        useEditorStore.setState({ files: {} });
      models.clear();
    };
  }, []);

  useEffect(() => {
    if (!activeFilePath) {
      setEditorInstance(null);
      setEditorModel(null);
    }
  }, [activeFilePath]);

  // Trigger inline action bubble from Monaco selection or current line
  const triggerInlineAction = useCallback(
    (ed: editor.ICodeEditor, autofocus = true) => {
      let selection = ed.getSelection();
      const model = ed.getModel();
      if (!model) return;

      // Gracefully select current cursor line if selection is empty
      if (autofocus && (!selection || selection.isEmpty())) {
        const pos = ed.getPosition();
        if (pos) {
          const lineNumber = pos.lineNumber;
          const lineMaxCol = model.getLineMaxColumn(lineNumber);
          const lineSelection = new monaco.Selection(lineNumber, 1, lineNumber, lineMaxCol);
          ed.setSelection(lineSelection);
          selection = lineSelection;
        }
      }

      if (!selection || selection.isEmpty()) {
        setInlineActionState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        if (!autofocus) return;
        notificationContext?.showNotification(
          'Please highlight code to trigger AI Code Action',
          'info'
        );
        return;
      }

      const selectedText = model.getValueInRange(selection);
      if (!selectedText.trim()) {
        setInlineActionState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        if (!autofocus) return;
        notificationContext?.showNotification(
          'Please highlight non-empty code to trigger AI Code Action',
          'info'
        );
        return;
      }

      const pos = ed.getScrolledVisiblePosition
        ? ed.getScrolledVisiblePosition(selection.getEndPosition())
        : null;
      const start = ed.getScrolledVisiblePosition?.({
        lineNumber: selection.startLineNumber,
        column: selection.startColumn,
      });
      const height = editorContainerRef.current?.clientHeight || 600;
      const top =
        pos && pos.top + 160 > height && start && start.top > 160
          ? start.top - 150
          : pos
            ? pos.top + (pos.height ?? 20) + 6
            : 80;
      const left = pos ? Math.max(16, Math.min(pos.left, 500)) : 40;

      setInlineActionState({
        visible: true,
        filePath: useEditorStore.getState().activeFilePath || undefined,
        autofocus,
        selectedText,
        startLine: selection.startLineNumber,
        endLine: selection.endLineNumber,
        top,
        left,
      });
    },
    [notificationContext]
  );

  const handleMount = useCallback(
    (editor: editor.IStandaloneCodeEditor, monacoInstance: Monaco) => {
      setEditorInstance(editor);

      // Add Save Command once — invoking latest save handler ref to avoid stale closures
      editor.addCommand(monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyS, () => {
        if (saveHandlerRef.current) {
          saveHandlerRef.current();
        }
      });

      // Register Inline AI Code Action (Ctrl+K and Context Menu)
      editor.addAction({
        id: 'inline-code-action',
        label: 'AI: Code Action / Explain / Refactor',
        keybindings: [monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.KeyK],
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 1.5,
        run: (ed) => {
          triggerInlineAction(ed);
        },
      });

      if (onMount) {
        onMount(editor, monacoInstance);
      }
    },
    [onMount, triggerInlineAction]
  );

  // Reset cursor position when active file clears
  useEffect(() => {
    if (!activeFilePath) {
      setCursorPosition({ lineNumber: 1, column: 1 });
    }
  }, [activeFilePath]);

  // Track live cursor line/column in Monaco
  useEffect(() => {
    if (!editorInstance) return;
    const initialPos = editorInstance.getPosition?.();
    if (initialPos) {
      setCursorPosition({ lineNumber: initialPos.lineNumber, column: initialPos.column });
    }
    const cursorDisposable = editorInstance.onDidChangeCursorPosition?.((e) => {
      setCursorPosition({
        lineNumber: e.position.lineNumber,
        column: e.position.column,
      });
    });
    return () => {
      cursorDisposable?.dispose?.();
    };
  }, [editorInstance]);

  // Fetch workspace git status if caller did not provide live dirty/branch props
  useEffect(() => {
    if (isGitDirty !== undefined || !workspaceId || !session?.access_token) {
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
            setFetchedBranch(data.status.branch.trim());
          }
          const dirty = Boolean(
            (Array.isArray(data.status.modified) && data.status.modified.length > 0) ||
            (Array.isArray(data.status.staged) && data.status.staged.length > 0) ||
            (Array.isArray(data.status.untracked) && data.status.untracked.length > 0)
          );
          setFetchedDirty(dirty);
        }
      )
      .catch(() => {
        // Ignore offline/unpaired git status fetch errors
      });

    return () => controller.abort();
  }, [workspaceId, session?.access_token, isGitDirty]);

  // Close inline action bubble when active file changes
  useEffect(() => {
    setInlineActionState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  }, [activeFilePath]);

  // Selections made by keyboard or mouse show actions without stealing editor focus.
  useEffect(() => {
    if (!editorInstance) return;
    const selected = editorInstance.onDidChangeCursorSelection?.(() =>
      triggerInlineAction(editorInstance, false)
    );
    const scroll = editorInstance.onDidScrollChange?.(() => {
      setInlineActionState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    });
    let frame = 0;
    const blur = editorInstance.onDidBlurEditorWidget?.(() => {
      frame = requestAnimationFrame(() => {
        if (!document.activeElement?.closest('.ed-inline') && !editorInstance.hasWidgetFocus?.()) {
          setInlineActionState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        }
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      blur?.dispose();
      selected?.dispose();
      scroll?.dispose();
    };
  }, [editorInstance, triggerInlineAction]);

  const handleInlineBubbleSubmit = (
    prompt: string,
    actionType?: 'explain' | 'refactor' | 'test' | 'custom'
  ) => {
    const currentPath = inlineActionState.filePath;
    if (!currentPath || currentPath !== useEditorStore.getState().activeFilePath) return;
    const selected = editorInstance?.getSelection();
    const text = selected && editorInstance?.getModel()?.getValueInRange(selected);
    if (
      text !== inlineActionState.selectedText ||
      selected?.startLineNumber !== inlineActionState.startLine ||
      selected?.endLineNumber !== inlineActionState.endLine
    ) {
      setInlineActionState((prev) => ({ ...prev, visible: false }));
      return;
    }
    const snippet: CodeSnippetAttachment = {
      filePath: currentPath,
      startLine: inlineActionState.startLine,
      endLine: inlineActionState.endLine,
      code: inlineActionState.selectedText,
    };
    setInlineActionState((prev) => ({ ...prev, visible: false }));
    if (!readOnly) onTriggerCodeAction?.({ snippet, prompt, actionType });
  };

  const handleInlineBubbleClose = (restoreFocus = true) => {
    setInlineActionState((prev) => ({ ...prev, visible: false }));
    if (restoreFocus) editorInstance?.focus?.();
  };

  const effectiveBranch = branchName?.trim() || fetchedBranch || '—';
  const effectiveDirty = isGitDirty !== undefined ? isGitDirty : fetchedDirty;

  return (
    <main
      data-testid="editor-pane"
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        height: '100%',
        backgroundColor: 'var(--bg-app)',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Editor Tab Bar */}
      <TabManager readOnly={readOnly} />
      {activeFilePath && (
        <div className="ed-breadcrumb" aria-label="Current file path">
          {activeFilePath.split('/').join(' / ')}
        </div>
      )}

      {/* Main Code Editor Surface */}
      <div
        ref={editorContainerRef}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          backgroundColor: 'var(--bg-app)',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {activeFilePath ? (
          <MonacoEditor
            filePath={activeFilePath}
            value={value}
            defaultValue={defaultValue ?? (value === undefined ? '' : undefined)}
            language={language}
            theme="vs-dark"
            onChange={onChange}
            onMount={handleMount}
            readOnly={readOnly || (value === undefined && fileStatus?.state !== 'ready')}
            keepCurrentModel
          />
        ) : (
          <div data-testid="empty-editor-state" className="ed-empty">
            <div className="ed-empty-mark">
              <ProjectIcon name="code" />
            </div>
            <h2>No file open</h2>
            <p>Open a file from your workspace to start coding.</p>
            {onOpenExplorer && (
              <button onClick={onOpenExplorer}>
                Open File <ProjectIcon name="folder" />
              </button>
            )}
            {onOpenQuickOpen && (
              <button onClick={onOpenQuickOpen}>
                Quick Open <kbd>{/Mac/.test(navigator.platform) ? '⌘ P' : 'Ctrl + P'}</kbd>
              </button>
            )}
          </div>
        )}

        {activeFilePath && value === undefined && fileStatus?.state !== 'ready' && (
          <div className="ed-load" role="status">
            {fileStatus?.state === 'error' ? (
              <>
                <p>{fileStatus.error}</p>
                <button onClick={() => setRetry((n) => n + 1)}>Retry file load</button>
              </>
            ) : (
              <p>{'Loading file…'}</p>
            )}
          </div>
        )}
        {fileStatus?.state === 'ready' && (fileStatus.error || fileStatus.syncError) && (
          <div className="ed-save-error">
            {fileStatus.error && (
              <div role="alert">
                {fileStatus.error}
                <button onClick={() => void performSave()}>Retry save</button>
              </div>
            )}
            {fileStatus.syncError && (
              <div role="alert">
                {fileStatus.syncError}
                <button onClick={() => setRetry((n) => n + 1)}>Retry sync</button>
              </div>
            )}
          </div>
        )}
        {/* Contextual AI actions */}
        {!readOnly &&
          inlineActionState.visible &&
          activeFilePath &&
          inlineActionState.filePath === activeFilePath && (
            <InlineActionBubble
              filePath={activeFilePath}
              autofocus={inlineActionState.autofocus}
              selectedText={inlineActionState.selectedText}
              startLine={inlineActionState.startLine}
              endLine={inlineActionState.endLine}
              position={{ top: inlineActionState.top, left: inlineActionState.left }}
              onSubmit={handleInlineBubbleSubmit}
              onClose={handleInlineBubbleClose}
            />
          )}
      </div>

      {/* Bottom Status Bar */}
      <footer
        className="ws-status"
        style={{
          height: 'var(--statusbar-height)',
          backgroundColor: 'var(--bg-panel-solid)',
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 12px',
          fontSize: '11px',
          color: 'var(--text-muted)',
          userSelect: 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span
            data-testid="editor-git-branch"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              color: 'var(--text-secondary)',
            }}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
            {`${effectiveBranch}${effectiveDirty ? '*' : ''}`}
          </span>
          <span data-testid="editor-cursor-position">
            Ln {cursorPosition.lineNumber}, Col {cursorPosition.column}
          </span>
          <span>Spaces: 2</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          {runtimeStatus &&
            (onOpenRuntime ? (
              <button type="button" onClick={onOpenRuntime} title="Manage local runtime">
                Runtime {runtimeStatus}
              </button>
            ) : (
              <span>Runtime {runtimeStatus}</span>
            ))}
          <span>UTF-8</span>
          <span>{displayLanguage}</span>
          {fileStatus?.syncError && (
            <span style={{ color: 'var(--warning)' }}>File sync paused</span>
          )}
          {readOnly && <span className="cv-read-only">Read-only</span>}
          <CollaborationBadge
            state={connectionState || collaboration?.state || 'offline'}
            onRetry={onRetryCollaboration}
            compact
          />
        </div>
      </footer>
    </main>
  );
};

export default EditorPane;
