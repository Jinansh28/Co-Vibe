import React, { useEffect, useRef, useState } from 'react';
import {
  useDiagnosticsStore,
  type DiagnosticItem,
} from '../../features/editor/useDiagnosticsStore.js';
import { ProblemsView } from '../../features/editor/ProblemsView.js';
import {
  useTerminalStore,
  type TerminalLine,
  type DrawerTab,
} from '../../features/terminal/useTerminalStore.js';
import { TerminalOutput } from '../../features/terminal/TerminalOutput.js';
import { TestsView } from '../../features/terminal/TestsView.js';
import { sessionStatus, stripAnsi } from '../../features/terminal/testOutput.js';
import { parseCommandLine } from '../../features/terminal/executeCommand.js';
import { ResizeHandle, clampSize } from './ResizeHandle.js';
import type { RuntimeConnectionStatus } from '../../lib/runtimeConfig.js';
import { RUNTIME_URL } from '../../lib/runtimeConfig.js';
import '../../features/terminal/terminal.css';

export type { TerminalLine };
const tabs: DrawerTab[] = ['terminal', 'tests', 'problems', 'output'];
const EMPTY_LINES: TerminalLine[] = [];
const EMPTY_FILES: string[] = [];
interface TerminalPaneProps {
  readOnly?: boolean;
  isOpen: boolean;
  onClose?: () => void;
  onClear?: () => void;
  outputLines?: TerminalLine[];
  isRunning?: boolean;
  onSendInput?: (input: string, sessionId?: string) => void | Promise<void>;
  onRunCommand?: (command: string[], sessionId: string) => void | Promise<number | null>;
  onRunTests?: () => void;
  onReadTestConfig?: (path: string) => Promise<string>;
  workspaceId?: string | null;
  knownFiles?: string[];
  runType?: 'terminal' | 'tests';
  runtimeStatus?: RuntimeConnectionStatus;
  onNavigateToFile?: (filePath: string, line: number, column: number) => void;
  onFixWithAI?: (item: DiagnosticItem) => void;
  onFixTerminalError?: (errorText: string) => void;
  height?: number;
  minHeight?: number;
  maxHeight?: number;
  onResize?: (height: number) => void;
  onResetHeight?: () => void;
}
function keyboardTab(
  event: React.KeyboardEvent<HTMLButtonElement>,
  select: (index: number) => void,
  index: number,
  count: number
) {
  const next =
    event.key === 'ArrowRight'
      ? (index + 1) % count
      : event.key === 'ArrowLeft'
        ? (index + count - 1) % count
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? count - 1
            : null;
  if (next === null) return;
  event.preventDefault();
  select(next);
  const list = event.currentTarget.closest('[role="tablist"]');
  list?.querySelectorAll<HTMLButtonElement>('button[role="tab"]')[next]?.focus();
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  isOpen,
  onClose,
  onClear,
  outputLines,
  isRunning,
  onSendInput,
  onRunCommand,
  onRunTests,
  onReadTestConfig,
  workspaceId,
  knownFiles = EMPTY_FILES,
  readOnly = false,
  runType,
  runtimeStatus,
  onNavigateToFile,
  onFixWithAI,
  onFixTerminalError,
  height,
  minHeight = 140,
  maxHeight = 520,
  onResize,
  onResetHeight,
}) => {
  const [internalHeight, setInternalHeight] = useState(220);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pendingInput, setPendingInput] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState('');
  const panel = useRef<HTMLElement>(null);
  const activeTab = useTerminalStore((s) => s.drawerTab);
  const setActiveTab = useTerminalStore((s) => s.setDrawerTab);
  const sessions = useTerminalStore((s) => s.sessions);
  const activeSessionId = useTerminalStore((s) => s.activeSessionId);
  const activeTestSessionId = useTerminalStore((s) => s.activeTestSessionId);
  const createSession = useTerminalStore((s) => s.createSession);
  const closeSession = useTerminalStore((s) => s.closeSession);
  const selectSession = useTerminalStore((s) => s.setActiveSession);
  const clearSession = useTerminalStore((s) => s.clearSession);
  const stopSession = useTerminalStore((s) => s.stopSession);
  const scope = useTerminalStore((s) => s.scope);
  const visited = useRef(new Set<DrawerTab>(['terminal']));
  visited.current.add(activeTab);
  const terminalSessions = sessions.filter((s) => s.runType === 'terminal');
  const activeSession =
    terminalSessions.find((s) => s.id === activeSessionId) ?? terminalSessions[0];
  const testSession =
    sessions.find((s) => s.id === activeTestSessionId && s.runType === 'tests') ??
    [...sessions].reverse().find((s) => s.runType === 'tests');
  const id = activeSession?.id ?? 'default';
  const effectiveLines = readOnly
    ? EMPTY_LINES
    : (outputLines ?? activeSession?.lines ?? EMPTY_LINES);
  const running = !readOnly && (isRunning ?? Boolean(activeSession?.isRunning));
  const paired = runtimeStatus === 'paired';
  // Legacy local sessions have no paired workspace; a confirmed execution ID still permits stdin.
  const canInput =
    !readOnly &&
    Boolean(onSendInput) &&
    running &&
    Boolean(activeSession?.executionId) &&
    (paired || !workspaceId);
  const canCommand = !readOnly && Boolean(onRunCommand) && paired && !running;
  const diagnostics = useDiagnosticsStore((s) => s.diagnostics);
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const status = readOnly
    ? 'Read-only'
    : runtimeStatus === 'paired'
      ? 'Runtime connected'
      : runtimeStatus === 'unpaired'
        ? 'Runtime unpaired'
        : runtimeStatus === 'offline'
          ? 'Runtime offline'
          : 'Runtime status unavailable';
  const hasTerminalError = effectiveLines.some(
    (line) =>
      line.stream === 'stderr' ||
      (line.stream === 'exit' && line.exitCode !== 0) ||
      /^(?:\[Error\]|\[Timeout\])/.test(line.chunk || '')
  );
  const activeLabel = sessionStatus(activeSession);
  const effectiveHeight = clampSize(height ?? internalHeight, minHeight, maxHeight);
  const draft = drafts[id] ?? '';

  useEffect(() => {
    setDrafts({});
    setPendingInput({});
    setFeedback('');
  }, [scope]);
  useEffect(() => {
    if (isRunning && runType) setActiveTab(runType);
  }, [isRunning, runType, setActiveTab]);
  useEffect(() => {
    const viewport = window.visualViewport;
    const element = panel.current;
    if (!viewport || !element || !isOpen) return;
    const update = () => {
      element.style.setProperty('--td-viewport-height', viewport.height + 'px');
      element.style.setProperty(
        '--td-keyboard-offset',
        Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px'
      );
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [isOpen]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!draft.trim() || pendingInput[id] || (!canInput && !canCommand)) return;
    setFeedback('');
    if (canInput) {
      setPendingInput((previous) => ({ ...previous, [id]: true }));
      try {
        await onSendInput?.(draft, id);
        setDrafts((previous) => (previous[id] === draft ? { ...previous, [id]: '' } : previous));
      } catch {
        setFeedback('Input was not sent. Try again when the runtime is connected.');
      } finally {
        setPendingInput((previous) => ({ ...previous, [id]: false }));
      }
    } else {
      try {
        const command = parseCommandLine(draft);
        setDrafts((previous) => ({ ...previous, [id]: '' }));
        void onRunCommand?.(command, id);
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : 'Could not parse the command.');
      }
    }
  }
  function clear() {
    if (readOnly) return;
    clearSession(id);
    onClear?.();
  }
  async function copyOutput() {
    try {
      await navigator.clipboard.writeText(
        effectiveLines
          .map((line) =>
            line.stream === 'exit'
              ? '[Process exited with code ' + line.exitCode + ']\n'
              : stripAnsi(line.chunk || '')
          )
          .join('')
      );
      setFeedback('Output copied.');
    } catch {
      setFeedback('Unable to copy. Select the output and use your browser copy command.');
    }
  }

  return (
    <section
      ref={panel}
      hidden={!isOpen}
      className="ws-terminal td-drawer"
      data-testid="terminal-panel"
      aria-label="Workspace bottom drawer"
      style={{ height: effectiveHeight, display: isOpen ? 'flex' : 'none' }}
    >
      <ResizeHandle
        edge="top"
        currentSize={effectiveHeight}
        minSize={minHeight}
        maxSize={maxHeight}
        onResize={onResize ?? setInternalHeight}
        onReset={onResetHeight ?? (() => setInternalHeight(220))}
        label="Resize Terminal Panel"
        testId="terminal-resize-handle"
      />
      <header className="td-header">
        <div className="td-tabs" role="tablist" aria-label="Bottom drawer">
          {tabs.map((tab, index) => (
            <button
              key={tab}
              id={'td-tab-' + tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              aria-controls={'td-panel-' + tab}
              tabIndex={activeTab === tab ? 0 : -1}
              data-testid={'terminal-tab-' + tab}
              onClick={() => {
                setActiveTab(tab);
                setFeedback('');
              }}
              onKeyDown={(event) =>
                keyboardTab(event, (i) => setActiveTab(tabs[i]), index, tabs.length)
              }
            >
              {tab === 'terminal'
                ? 'Terminal'
                : tab === 'tests'
                  ? 'Tests'
                  : tab === 'problems'
                    ? 'Problems'
                    : 'Output'}
              {tab === 'problems' && diagnostics.length > 0 && (
                <span
                  data-testid="problems-badge"
                  className={'td-badge ' + (errorCount ? 'error-badge' : 'warning-badge')}
                  title={errorCount + ' errors, ' + warningCount + ' warnings'}
                >
                  {diagnostics.length}
                </span>
              )}
              {tab === 'tests' && testSession?.isRunning && !readOnly && (
                <span className="td-running-dot" title="Tests running" />
              )}
            </button>
          ))}
        </div>
        <div className="td-header-actions">
          <span
            className={'td-runtime ' + (paired && !readOnly ? 'td-success' : 'td-muted')}
            title={status}
          >
            <i />
            {status}
          </span>
          <button
            type="button"
            className="td-icon"
            onClick={onClose}
            title="Collapse drawer (processes continue)"
            aria-label="Close Terminal"
          >
            ⌄
          </button>
        </div>
      </header>

      <div
        id="td-panel-terminal"
        role="tabpanel"
        aria-labelledby="td-tab-terminal"
        hidden={activeTab !== 'terminal'}
        className="td-panel"
      >
        {!readOnly && (
          <div className="td-session-bar">
            <div
              className="td-sessions"
              role="tablist"
              aria-label="Terminal sessions"
              data-testid="terminal-session-tabs"
            >
              {terminalSessions.map((session, index) => (
                <div
                  key={session.id}
                  className={'td-session ' + (session.id === id ? 'td-selected' : '')}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={session.id === id}
                    tabIndex={session.id === id ? 0 : -1}
                    data-testid={'session-tab-' + session.id}
                    title={sessionStatus(session)}
                    onClick={() => {
                      selectSession(session.id);
                      setFeedback('');
                    }}
                    onKeyDown={(event) =>
                      keyboardTab(
                        event,
                        (i) => selectSession(terminalSessions[i].id),
                        index,
                        terminalSessions.length
                      )
                    }
                  >
                    <i
                      className={'td-session-dot ' + (session.isRunning ? 'td-running-dot' : '')}
                    />
                    <span>{session.title}</span>
                    <span className="td-session-status">{sessionStatus(session)}</span>
                  </button>
                  {(terminalSessions.length > 1 || session.isRunning) && (
                    <button
                      type="button"
                      className="td-icon td-close-session"
                      aria-label={
                        session.isRunning
                          ? 'Stop and close ' + session.title
                          : 'Close ' + session.title
                      }
                      title={
                        session.isRunning ? 'Terminate process and close session' : 'Close session'
                      }
                      data-testid={'close-session-' + session.id}
                      onClick={() => {
                        closeSession(session.id);
                        setDrafts((previous) => {
                          const next = { ...previous };
                          delete next[session.id];
                          return next;
                        });
                        setFeedback('');
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
            <button
              type="button"
              className="td-icon"
              data-testid="new-terminal-btn"
              aria-label="New Terminal"
              title="New Terminal (Ctrl+Shift+Backquote)"
              onClick={() => {
                createSession();
                setFeedback('');
              }}
            >
              +
            </button>
          </div>
        )}
        <div className="td-session-details">
          <span
            className={
              'td-process ' +
              (running
                ? 'td-running'
                : activeSession?.outcome?.kind === 'error' ||
                    (activeSession?.outcome?.kind === 'exited' &&
                      activeSession.outcome.exitCode !== 0)
                  ? 'td-error'
                  : 'td-neutral')
            }
          >
            <i />
            {readOnly ? 'Read-only' : activeLabel}
          </span>
          {!readOnly && activeSession?.cwd && (
            <span className="td-muted" title="Working directory">
              cwd {activeSession.cwd}
            </span>
          )}
          <div className="td-toolbar-actions">
            {running && (
              <button
                className="td-button"
                disabled={!paired && Boolean(workspaceId)}
                onClick={() => void stopSession(id)}
              >
                Stop
              </button>
            )}
            {!readOnly && hasTerminalError && onFixTerminalError && (
              <button
                data-testid="fix-terminal-error-btn"
                className="td-button td-ai"
                onClick={() =>
                  onFixTerminalError(
                    effectiveLines
                      .filter(
                        (line) =>
                          line.stream === 'stderr' ||
                          line.stream === 'system' ||
                          line.stream === 'exit'
                      )
                      .map((line) =>
                        stripAnsi(
                          line.stream === 'exit' ? 'Exit ' + line.exitCode : line.chunk || ''
                        )
                      )
                      .join('')
                  )
                }
              >
                Fix with AI
              </button>
            )}
            {!readOnly && (
              <>
                <button
                  type="button"
                  className="td-button"
                  title="Copy output"
                  disabled={!effectiveLines.length}
                  onClick={() => void copyOutput()}
                >
                  Copy
                </button>
                <button
                  type="button"
                  className="td-button"
                  title="Clear Log"
                  aria-label="Clear Log"
                  disabled={!effectiveLines.length}
                  onClick={clear}
                >
                  Clear
                </button>
              </>
            )}
          </div>
        </div>
        <TerminalOutput
          lines={effectiveLines}
          sessionKey={id + ':' + (activeSession?.startedAt ?? 0)}
          visible={isOpen && activeTab === 'terminal'}
          empty={
            <div className="td-message" data-testid="terminal-empty-state">
              <strong>{readOnly ? 'Read-only terminal' : 'No terminal output yet'}</strong>
              <span>
                {readOnly
                  ? 'Terminal actions require workspace edit access.'
                  : paired
                    ? 'Run a workspace command or use Run in the toolbar.'
                    : 'Connect your local runtime to execute commands.'}
              </span>
            </div>
          }
        />
        {!readOnly && (
          <form className="td-input-bar" onSubmit={submit}>
            <span aria-hidden="true" className="td-prompt">
              {running ? '›' : '$'}
            </span>
            <input
              aria-label={running ? 'Terminal stdin input' : 'Terminal command'}
              data-testid={running ? 'terminal-stdin-input' : 'terminal-command-input'}
              type="text"
              spellCheck={false}
              autoComplete="off"
              value={draft}
              onChange={(event) =>
                setDrafts((previous) => ({ ...previous, [id]: event.target.value }))
              }
              disabled={running ? !canInput || pendingInput[id] : !canCommand}
              placeholder={
                running
                  ? canInput
                    ? 'Send input to the running process…'
                    : activeSession?.executionId
                      ? 'Input unavailable while disconnected'
                      : 'Waiting for process…'
                  : paired
                    ? 'Enter a command, e.g. npm run dev'
                    : 'Connect runtime to run a command'
              }
            />
            <button
              type="submit"
              className="td-button"
              disabled={!draft.trim() || (!canInput && !canCommand) || pendingInput[id]}
            >
              {running ? 'Send' : 'Run'}
            </button>
          </form>
        )}
        {feedback && (
          <div className="td-feedback" role="status">
            {feedback}
          </div>
        )}
      </div>
      {visited.current.has('tests') && (
        <div
          id="td-panel-tests"
          role="tabpanel"
          aria-labelledby="td-tab-tests"
          hidden={activeTab !== 'tests'}
          className="td-panel"
        >
          <TestsView
            visible={isOpen && activeTab === 'tests'}
            session={readOnly ? undefined : testSession}
            runtimeStatus={runtimeStatus}
            readOnly={readOnly}
            knownFiles={knownFiles}
            onReadConfig={onReadTestConfig}
            onRun={onRunTests}
            onStop={testSession ? () => void stopSession(testSession.id) : undefined}
            onNavigate={onNavigateToFile}
            onFix={onFixTerminalError}
          />
        </div>
      )}
      {visited.current.has('problems') && (
        <div
          id="td-panel-problems"
          role="tabpanel"
          aria-labelledby="td-tab-problems"
          hidden={activeTab !== 'problems'}
          className="td-panel"
        >
          <ProblemsView
            onNavigateToFile={onNavigateToFile}
            onFixWithAI={readOnly ? undefined : onFixWithAI}
            readOnly={readOnly}
          />
        </div>
      )}
      {visited.current.has('output') && (
        <div
          id="td-panel-output"
          role="tabpanel"
          aria-labelledby="td-tab-output"
          hidden={activeTab !== 'output'}
          className="td-panel"
        >
          <div className="td-message" data-testid="output-status-log">
            <strong>{status}</strong>
            <span>
              {paired
                ? 'Local runtime connected and paired (' + RUNTIME_URL + ').'
                : runtimeStatus === 'unpaired'
                  ? 'Local runtime reachable, awaiting pairing.'
                  : runtimeStatus === 'offline'
                    ? 'Local runtime offline (' + RUNTIME_URL + ').'
                    : 'Runtime connection status is unavailable.'}
            </span>
          </div>
        </div>
      )}
    </section>
  );
};
