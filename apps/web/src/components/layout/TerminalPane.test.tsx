// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import React from 'react';
import { TerminalPane } from './TerminalPane.js';
import { useDiagnosticsStore, DiagnosticItem } from '../../features/editor/useDiagnosticsStore.js';
import { useTerminalStore } from '../../features/terminal/useTerminalStore.js';

describe('TerminalPane Component with Problems Drawer & Multi-Tab Sessions', () => {
  beforeEach(() => {
    useDiagnosticsStore.getState().clearDiagnostics();
    useTerminalStore.getState().resetSessions();
    vi.restoreAllMocks();
  });

  it('renders terminal drawer with tabs when isOpen is true', () => {
    render(<TerminalPane isOpen={true} />);

    expect(screen.getByTestId('terminal-tab-terminal')).toBeDefined();
    expect(screen.getByTestId('terminal-tab-output')).toBeDefined();
    expect(screen.getByTestId('terminal-tab-problems')).toBeDefined();
    expect(screen.getByTestId('terminal-tab-tests')).toBeDefined();
    expect(screen.getByTestId('terminal-session-tabs')).toBeDefined();
    expect(screen.getByTestId('new-terminal-btn')).toBeDefined();
  });

  it('hides the terminal without unmounting it', () => {
    const { container } = render(<TerminalPane isOpen={false} />);
    expect((container.firstElementChild as HTMLElement).hidden).toBe(true);
  });

  it('does not show problem count badge on Problems tab when diagnostics store is empty', () => {
    render(<TerminalPane isOpen={true} />);
    expect(screen.queryByTestId('problems-badge')).toBeNull();
  });

  it('displays updated count badge on the Problems tab header when diagnostics exist', () => {
    const items: DiagnosticItem[] = [
      {
        id: '1',
        filePath: 'src/App.tsx',
        message: 'Cannot find name "x".',
        severity: 'error',
        startLineNumber: 10,
        startColumn: 1,
        endLineNumber: 10,
        endColumn: 2,
      },
      {
        id: '2',
        filePath: 'src/App.tsx',
        message: 'Unused variable "y".',
        severity: 'warning',
        startLineNumber: 12,
        startColumn: 1,
        endLineNumber: 12,
        endColumn: 2,
      },
    ];
    useDiagnosticsStore.getState().setDiagnostics(items);

    render(<TerminalPane isOpen={true} />);

    const badge = screen.getByTestId('problems-badge');
    expect(badge).toBeDefined();
    expect(badge.textContent).toBe('2');
    expect(badge.className).toContain('error-badge');
  });

  it('switches to Problems tab and displays ProblemsView when Problems tab is clicked', () => {
    render(<TerminalPane isOpen={true} />);

    // Initially in terminal tab (shows honest empty state rather than fake Vite banner)
    expect(screen.getByTestId('terminal-empty-state').textContent).toContain(
      'No terminal output yet'
    );
    expect(screen.queryByText('VITE v5.4.10 ready in 240 ms')).toBeNull();
    expect(screen.queryByTestId('problems-empty-state')).toBeNull();

    // Click Problems tab
    fireEvent.click(screen.getByTestId('terminal-tab-problems'));

    // ProblemsView is rendered with empty state
    expect(screen.getByTestId('problems-empty-state')).toBeDefined();
    expect(screen.getByText('No diagnostics or errors detected.')).toBeDefined();
  });

  it('renders honest empty state for tests tab and live runtime status for output tab', () => {
    render(<TerminalPane isOpen={true} runtimeStatus="paired" />);

    fireEvent.click(screen.getByTestId('terminal-tab-tests'));
    expect(screen.getByTestId('tests-empty-state').textContent).toContain('No test run yet');
    expect(screen.queryByText(/6 test suites passed/)).toBeNull();

    fireEvent.click(screen.getByTestId('terminal-tab-output'));
    expect(screen.getByTestId('output-status-log').textContent).toContain('connected and paired');
    expect(screen.queryByText(/Container sandbox ready/)).toBeNull();
  });

  it('renders diagnostics list in Problems tab and passes onNavigateToFile and onFixWithAI', () => {
    const items: DiagnosticItem[] = [
      {
        id: 'src/App.tsx:14:5:2304:Cannot find name "foo".',
        filePath: 'src/App.tsx',
        message: 'Cannot find name "foo". Did you mean "for"?',
        severity: 'error',
        startLineNumber: 14,
        startColumn: 5,
        endLineNumber: 14,
        endColumn: 8,
        code: 'ts(2304)',
      },
    ];
    useDiagnosticsStore.getState().setDiagnostics(items);

    const mockNavigate = vi.fn();
    const mockFixWithAI = vi.fn();

    render(
      <TerminalPane isOpen={true} onNavigateToFile={mockNavigate} onFixWithAI={mockFixWithAI} />
    );

    // Switch to problems tab
    fireEvent.click(screen.getByTestId('terminal-tab-problems'));

    expect(screen.getByTestId('problems-view')).toBeDefined();
    expect(screen.getByText('Cannot find name "foo". Did you mean "for"?')).toBeDefined();

    // Click problem row -> onNavigateToFile
    const row = screen.getByTestId('problem-row-src/App.tsx:14:5:2304:Cannot find name "foo".');
    fireEvent.click(row);
    expect(mockNavigate).toHaveBeenCalledWith('src/App.tsx', 14, 5);

    // Click Fix with AI -> onFixWithAI
    const fixBtn = screen.getByTestId('fix-ai-btn-src/App.tsx:14:5:2304:Cannot find name "foo".');
    fireEvent.click(fixBtn);
    expect(mockFixWithAI).toHaveBeenCalledWith(items[0]);
  });

  it('creates new terminal tabs via + button, switches between isolated session logs, and routes stdin', async () => {
    const mockSendInput = vi.fn();
    render(<TerminalPane isOpen={true} onSendInput={mockSendInput} />);

    // Only 1 session initially -> no close button shown
    expect(screen.queryByTestId('close-session-default')).toBeNull();
    expect(screen.getByText('Terminal 1')).toBeDefined();

    // Click + to create a second session
    fireEvent.click(screen.getByTestId('new-terminal-btn'));

    const sessions = useTerminalStore.getState().sessions;
    expect(sessions).toHaveLength(2);
    const secondId = sessions[1].id;

    // Close button now appears for both tabs
    expect(screen.getByTestId('close-session-default')).toBeDefined();
    expect(screen.getByTestId(`close-session-${secondId}`)).toBeDefined();

    // Append isolated outputs and mark both running
    act(() => {
      useTerminalStore
        .getState()
        .appendLine('default', { stream: 'stdout', chunk: 'dev server output' });
      useTerminalStore.getState().setSessionRunning('default', true, 'exec-1', null);
      useTerminalStore
        .getState()
        .appendLine(secondId, { stream: 'stdout', chunk: 'interactive cli output' });
      useTerminalStore.getState().setSessionRunning(secondId, true, 'exec-2', null);
    });

    // Tab 2 is active and displays its own output
    expect(screen.getByText('interactive cli output')).toBeDefined();
    expect(screen.queryByText('dev server output')).toBeNull();

    // Submit stdin in Tab 2
    const stdinInput = screen.getByTestId('terminal-stdin-input') as HTMLInputElement;
    fireEvent.change(stdinInput, { target: { value: 'hello tab 2' } });
    await act(async () => {
      fireEvent.submit(stdinInput.closest('form')!);
    });
    expect(mockSendInput).toHaveBeenCalledWith('hello tab 2', secondId);
    expect(stdinInput.value).toBe('');

    // Switch back to Tab 1
    fireEvent.click(screen.getByTestId('session-tab-default'));
    expect(screen.getByText('dev server output')).toBeDefined();
    expect(screen.queryByText('interactive cli output')).toBeNull();
  });

  it('closes a running session tab via ✕, kills its runtime process, and switches to remaining tab', () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true })));

    const store = useTerminalStore.getState();
    const secondId = store.createSession('npm run dev');
    const abortController = new AbortController();
    const abortSpy = vi.spyOn(abortController, 'abort');
    store.setSessionRunning(secondId, true, 'exec-running-99', abortController);
    store.appendLine('default', { stream: 'stdout', chunk: 'tab 1 idle log' });

    render(<TerminalPane isOpen={true} />);

    // Verify running indicator dot on second tab
    const secondTab = screen.getByTestId(`session-tab-${secondId}`);
    expect(secondTab.textContent).toContain('Running');

    // Click close button on second tab
    fireEvent.click(screen.getByTestId(`close-session-${secondId}`));

    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:7890/api/v1/exec/exec-running-99/kill',
      { method: 'POST' }
    );
    expect(useTerminalStore.getState().sessions).toHaveLength(1);
    expect(useTerminalStore.getState().activeSessionId).toBe('default');
    expect(screen.getByText('tab 1 idle log')).toBeDefined();
  });
  it('keeps a live session and its draft through drawer tabs, collapse, and resize', () => {
    const store = useTerminalStore.getState();
    const controller = new AbortController();
    store.setSessionRunning('default', true, 'exec-1', controller);
    store.appendLine('default', { stream: 'stdout', chunk: 'live output' });
    const send = vi.fn();
    const { rerender } = render(
      <TerminalPane isOpen onSendInput={send} runtimeStatus="paired" height={220} />
    );
    fireEvent.change(screen.getByTestId('terminal-stdin-input'), {
      target: { value: 'pending text' },
    });
    fireEvent.click(screen.getByTestId('terminal-tab-tests'));
    fireEvent.click(screen.getByTestId('terminal-tab-problems'));
    rerender(
      <TerminalPane isOpen={false} onSendInput={send} runtimeStatus="paired" height={220} />
    );
    rerender(<TerminalPane isOpen onSendInput={send} runtimeStatus="paired" height={450} />);
    fireEvent.click(screen.getByTestId('terminal-tab-terminal'));
    expect((screen.getByTestId('terminal-stdin-input') as HTMLInputElement).value).toBe(
      'pending text'
    );
    expect(screen.getByText('live output')).toBeDefined();
    expect(controller.signal.aborted).toBe(false);
    expect(useTerminalStore.getState().sessions[0].executionId).toBe('exec-1');
    fireEvent.keyDown(screen.getByTestId('terminal-tab-terminal'), { key: 'ArrowRight' });
    expect(screen.getByTestId('terminal-tab-tests').getAttribute('aria-selected')).toBe('true');
  });

  it('runs an argv command and handles invalid input without dispatching it', () => {
    const run = vi.fn();
    render(<TerminalPane isOpen runtimeStatus="paired" onRunCommand={run} />);
    const input = screen.getByTestId('terminal-command-input');
    fireEvent.change(input, { target: { value: 'node "src/with spaces.js"' } });
    fireEvent.submit(input.closest('form')!);
    expect(run).toHaveBeenCalledWith(['node', 'src/with spaces.js'], 'default');
    fireEvent.change(input, { target: { value: 'npm test | other' } });
    fireEvent.submit(input.closest('form')!);
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Enter a single command and its arguments.')).toBeDefined();
  });

  it('shows tests separately, displays actual results, and navigates to failure locations', async () => {
    const store = useTerminalStore.getState();
    const terminalController = new AbortController();
    store.setSessionRunning('default', true, 'terminal-exec', terminalController);
    store.appendLine('default', { stream: 'stdout', chunk: 'preserved terminal output' });
    const run = vi.fn(),
      navigate = vi.fn();
    const read = vi.fn().mockResolvedValue(JSON.stringify({ scripts: { test: 'vitest run' } }));
    render(
      <TerminalPane
        isOpen
        runtimeStatus="paired"
        onReadTestConfig={read}
        onRunTests={run}
        onNavigateToFile={navigate}
        knownFiles={['src/a.test.ts']}
      />
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('terminal-tab-tests'));
    });
    await waitFor(() => expect(screen.getByText('Tests available')).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: /^Run tests$/ }));
    expect(run).toHaveBeenCalledOnce();
    let testId = '';
    const controller = new AbortController();
    act(() => {
      testId = store.createSession('npm test', 'tests');
      store.startExecution(testId, ['npm', 'test'], '.', controller);
      store.setSessionRunning(testId, true, 'test-exec', controller);
    });
    expect(screen.getByText('Running tests')).toBeDefined();
    act(() => {
      store.appendLine(testId, {
        stream: 'stdout',
        chunk: 'Tests 1 failed | 2 passed (3)\nFAIL src/a.test.ts\n',
      });
      store.appendLine(testId, {
        stream: 'stderr',
        chunk: 'at src/a.test.ts:9:3\nAssertion failed\n',
      });
      store.finishExecution(testId, controller, { kind: 'exited', exitCode: 1 });
    });
    expect(screen.getByText('Tests failed')).toBeDefined();
    expect(screen.getByText('2 passed')).toBeDefined();
    expect(screen.getByText('1 failed')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'src/a.test.ts L9 C3' }));
    expect(navigate).toHaveBeenCalledWith('src/a.test.ts', 9, 3);
    fireEvent.click(screen.getByTestId('terminal-tab-terminal'));
    expect(screen.getByText('preserved terminal output')).toBeDefined();
    expect(terminalController.signal.aborted).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByTestId('terminal-tab-tests'));
    });
    expect(screen.getByText('Tests failed')).toBeDefined();
    act(() => {
      const rerun = new AbortController();
      store.startExecution(testId, ['npm', 'test'], '.', rerun);
      store.appendLine(testId, { stream: 'stdout', chunk: 'Tests 3 passed (3)\n' });
      store.finishExecution(testId, rerun, { kind: 'exited', exitCode: 0 });
    });
    expect(screen.getByText('Passed', { exact: true })).toBeDefined();
    expect(screen.getByText('3 passed')).toBeDefined();
  });

  it('distinguishes no test script, execution error, runtime unavailability and read-only', async () => {
    const run = vi.fn();
    const read = vi.fn().mockResolvedValue(JSON.stringify({ scripts: {} }));
    const { rerender } = render(
      <TerminalPane isOpen runtimeStatus="paired" onReadTestConfig={read} onRunTests={run} />
    );
    fireEvent.click(screen.getByTestId('terminal-tab-tests'));
    await waitFor(() =>
      expect(screen.getAllByText('No test script detected').length).toBeGreaterThan(0)
    );
    const store = useTerminalStore.getState();
    const controller = new AbortController();
    act(() => {
      const testId = store.createSession('npm test', 'tests');
      store.startExecution(testId, ['npm', 'test'], '.', controller);
      store.appendLine(testId, { stream: 'system', chunk: '[Error] sandbox unavailable' });
      store.finishExecution(testId, controller, { kind: 'error', message: 'sandbox unavailable' });
    });
    expect(screen.getByText('Execution error')).toBeDefined();
    rerender(<TerminalPane isOpen runtimeStatus="offline" onRunTests={run} />);
    expect(
      (screen.getByRole('button', { name: 'Rerun tests' }) as HTMLButtonElement).disabled
    ).toBe(true);
    rerender(
      <TerminalPane isOpen readOnly runtimeStatus="paired" onRunTests={run} onRunCommand={run} />
    );
    expect(screen.getByText('Test execution requires workspace edit access.')).toBeDefined();
    fireEvent.click(screen.getByTestId('terminal-tab-terminal'));
    expect(screen.queryByTestId('terminal-command-input')).toBeNull();
    expect(screen.queryByTestId('new-terminal-btn')).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });
});
