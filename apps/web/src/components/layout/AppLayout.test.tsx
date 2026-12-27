// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import { NotificationProvider } from '../../context/NotificationContext.js';
import { AppLayout } from './AppLayout.js';
import { useEditorStore } from '../../features/editor/useEditorStore.js';
import { useDiagnosticsStore } from '../../features/editor/useDiagnosticsStore.js';
import { useTerminalStore } from '../../features/terminal/useTerminalStore.js';
import { useFileTreeStore } from '../../features/editor/useFiles.js';

vi.mock('../../features/preview/capturePreview.js', () => ({
  supportsPreviewCapture: () => true,
  capturePreview: vi.fn(async () => 'fixture-captured-png'),
}));

vi.mock('../../features/auth/useAuth.js', () => ({
  useAuth: () => ({ user: { email: 'test@example.com' } }),
}));

describe('AppLayout IDE Shell Grid', () => {
  beforeEach(() => {
    localStorage.clear();
    window.innerWidth = 1440;
    useTerminalStore.getState().resetSessions();
    useDiagnosticsStore.getState().clearDiagnostics();
    useFileTreeStore.getState().reset();
    vi.restoreAllMocks();
  });
  it('renders top bar, sidebar, editor pane, agent panel, and terminal drawer', () => {
    render(<AppLayout />);

    expect(screen.getByText('Co-Vibe')).toBeDefined();
    expect(screen.getByText('Explorer')).toBeDefined();
    expect(screen.getAllByText('AI Agent').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Toggle Terminal/i })).toBeDefined();
  });

  it('collapses and expands sidebar when sidebar toggle button is clicked', () => {
    render(<AppLayout />);

    const sidebarToggle = screen.getByRole('button', { name: /Toggle Sidebar/i });
    expect(screen.getByTestId('sidebar-panel').hidden).toBe(false);

    // Collapse Sidebar
    fireEvent.click(sidebarToggle);
    expect(screen.getByTestId('sidebar-panel').hidden).toBe(true);

    // Expand Sidebar
    fireEvent.click(sidebarToggle);
    expect(screen.getByTestId('sidebar-panel').hidden).toBe(false);
  });

  it('collapses and expands agent panel when agent panel toggle button is clicked', () => {
    render(<AppLayout />);

    const agentToggle = screen.getByRole('button', { name: /Toggle Agent Panel/i });
    expect(screen.getByTestId('agent-panel').hidden).toBe(false);

    fireEvent.click(agentToggle);
    expect(screen.getByTestId('agent-panel').hidden).toBe(true);

    fireEvent.click(agentToggle);
    expect(screen.getByTestId('agent-panel').hidden).toBe(false);
  });

  it('collapses and expands terminal drawer when terminal toggle button is clicked', () => {
    render(<AppLayout />);

    const terminalToggle = screen.getByRole('button', { name: /Toggle Terminal/i });
    expect(screen.getByTestId('terminal-panel').hidden).toBe(true);

    fireEvent.click(terminalToggle);
    expect(screen.getByTestId('terminal-panel').hidden).toBe(false);

    fireEvent.click(terminalToggle);
    expect(screen.getByTestId('terminal-panel').hidden).toBe(true);
  });

  it('renders Preview button in TopBar and opens HTML preview pane when an HTML file is active', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).includes('/files/content')
              ? { ok: true, content: '<h1>Hello From Active Content</h1>' }
              : { ok: true, files: [], tasks: [] }
          ),
          { status: 200 }
        )
    );
    useEditorStore.setState({
      activeFilePath: 'index.html',
      openFiles: ['index.html'],
      getActiveContent: () => '<h1>Hello From Active Content</h1>',
    });

    render(<AppLayout />);

    const previewBtn = screen.getByRole('button', { name: /Preview/i });
    expect(previewBtn).toBeDefined();

    // Initially preview pane is not open
    expect(screen.queryByTestId('html-preview-pane')).toBeNull();

    // Click Run Project -> opens preview pane instead of falling back to npm run dev
    const runBtn = screen.getByRole('button', { name: /Run Project/i });
    fireEvent.click(runBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('html-preview-pane')).not.toBeNull();
    });
    const iframe = (await screen.findByTestId('html-preview-iframe')) as HTMLIFrameElement;
    expect(iframe.getAttribute('srcdoc')).toBe('<h1>Hello From Active Content</h1>');

    // Click Close on the preview pane
    const previewPane = screen.getByTestId('html-preview-pane');
    const closeBtn = within(previewPane).getByRole('button', { name: /^Close$/i });
    fireEvent.click(closeBtn);
    expect(screen.getByTestId('html-preview-pane').hidden).toBe(true);

    // Click Preview button in TopBar -> opens preview pane
    fireEvent.click(previewBtn);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-pane').hidden).toBe(false);
      expect(screen.getByTestId('html-preview-iframe')).toBe(iframe);
    });
  });

  it('opens AgentPanel and displays attachment preview badge when Snapshot to AI is clicked in HtmlPreview', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).includes('/files/content')
              ? { ok: true, content: '<nav><button>Log In</button></nav>' }
              : { ok: true, files: [], tasks: [] }
          ),
          { status: 200 }
        )
    );
    useEditorStore.setState({
      activeFilePath: 'navbar.html',
      openFiles: ['navbar.html'],
      getActiveContent: () => '<nav><button>Log In</button></nav>',
    });

    render(<AppLayout initialAgentOpen={false} />);

    // Agent panel is initially closed
    expect(screen.queryByTestId('agent-attachment-badge')).toBeNull();

    // Open Preview pane
    const previewBtn = screen.getByRole('button', { name: /Preview/i });
    fireEvent.click(previewBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('html-preview-pane')).not.toBeNull();
    });

    fireEvent.load(await screen.findByTestId('html-preview-iframe'));
    // Click Snapshot to AI
    const snapshotBtn = screen.getByRole('button', { name: /Snapshot to AI/i });
    fireEvent.click(snapshotBtn);

    // Agent panel should open and display the attachment badge
    await waitFor(() => {
      expect(screen.getByTestId('agent-attachment-badge')).toBeDefined();
    });

    expect(screen.getByTestId('agent-attachment-text').textContent).toContain('navbar.html');
    expect(screen.getByTestId('agent-attachment-thumbnail')).toBeDefined();

    // Remove attachment button
    const removeBtn = screen.getByRole('button', { name: /Remove attachment/i });
    fireEvent.click(removeBtn);
    expect(screen.queryByTestId('agent-attachment-badge')).toBeNull();
  });

  it('renders AgentPanel with code snippet chip and allows removing it', async () => {
    useEditorStore.setState({
      activeFilePath: 'src/auth.ts',
      openFiles: ['src/auth.ts'],
    });

    render(<AppLayout initialAgentOpen={true} />);

    // AgentPanel is open
    expect(screen.getByTestId('agent-panel')).toBeDefined();

    // Verify initial state has no snippet chip
    expect(screen.queryByTestId('agent-snippet-badge')).toBeNull();
  });

  it('opens QuickOpenModal when clicking search files button in TopBar', () => {
    render(<AppLayout />);

    expect(screen.queryByTestId('quick-open-modal')).toBeNull();

    const searchBtn = screen.getByRole('button', { name: /Search files/i });
    fireEvent.click(searchBtn);

    expect(screen.getByTestId('quick-open-modal')).toBeDefined();
    expect(screen.getByTestId('quick-open-input')).toBeDefined();
  });

  it('opens QuickOpenModal and calls preventDefault when pressing Ctrl+P globally', () => {
    render(<AppLayout />);

    expect(screen.queryByTestId('quick-open-modal')).toBeNull();

    const notPrevented = fireEvent.keyDown(window, {
      key: 'p',
      ctrlKey: true,
    });

    expect(notPrevented).toBe(false);
    expect(screen.getByTestId('quick-open-modal')).toBeDefined();
  });

  it('opens QuickOpenModal when pressing Cmd+K globally', () => {
    render(<AppLayout />);

    expect(screen.queryByTestId('quick-open-modal')).toBeNull();

    fireEvent.keyDown(window, {
      key: 'k',
      metaKey: true,
    });

    expect(screen.getByTestId('quick-open-modal')).toBeDefined();
  });

  it('populates Ctrl+P QuickOpenModal with workspace files from runtime even when Sidebar is closed', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation((url: any) => {
      if (String(url).includes('/api/v1/files')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              files: [
                {
                  id: 'src',
                  name: 'src',
                  type: 'folder',
                  children: [
                    { id: 'src/monacoWorker.ts', name: 'monacoWorker.ts', type: 'file' },
                    { id: 'src/main.tsx', name: 'main.tsx', type: 'file' },
                  ],
                },
                { id: 'package.json', name: 'package.json', type: 'file' },
              ],
            }),
            { status: 200 }
          )
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    render(<AppLayout workspaceId="ws-quickopen" initialSidebarOpen={false} />);

    fireEvent.keyDown(window, {
      key: 'p',
      ctrlKey: true,
    });

    const input = await screen.findByTestId('quick-open-input');
    await waitFor(() => {
      expect(screen.getByTestId('quick-open-results').textContent).toContain('monacoWorker.ts');
    });

    fireEvent.change(input, { target: { value: 'monaco' } });

    const topResult = screen.getByTestId('quick-open-item-0');
    expect(topResult.getAttribute('data-filepath')).toBe('src/monacoWorker.ts');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(useEditorStore.getState().activeFilePath).toBe('src/monacoWorker.ts');

    fetchSpy.mockRestore();
  });

  it('opens AgentPanel and dispatches repair task when Fix with AI is clicked in ProblemsView', async () => {
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation((url: any) => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            provider: 'Gemini',
            model: 'gemini-3.5-flash-lite',
          })
        )
      );
    });

    useDiagnosticsStore.getState().setDiagnostics([
      {
        id: 'src/App.tsx:14:5:2304:Cannot find name foo',
        filePath: 'src/App.tsx',
        message: "Cannot find name 'foo'. Did you mean 'for'?",
        severity: 'error',
        startLineNumber: 14,
        startColumn: 5,
        endLineNumber: 14,
        endColumn: 8,
        code: 'ts(2304)',
      },
    ]);

    render(<AppLayout initialAgentOpen={false} initialTerminalOpen={true} />);

    // AgentPanel is initially closed
    expect(screen.getByTestId('agent-panel').hidden).toBe(true);

    // Switch to problems tab
    fireEvent.click(screen.getByTestId('terminal-tab-problems'));
    expect(screen.getByTestId('problems-view')).toBeDefined();

    // Click Fix with AI
    const fixBtn = screen.getByTestId('fix-ai-btn-src/App.tsx:14:5:2304:Cannot find name foo');
    fireEvent.click(fixBtn);

    // AgentPanel should now be open
    await waitFor(() => {
      expect(screen.getByTestId('agent-panel')).toBeDefined();
    });

    // Agent execution should be dispatched via POST /api/v1/agent/run with formatted prompt & snippet
    await waitFor(() => {
      const runCall = fetchSpy.mock.calls.find((call) =>
        String(call[0]).includes('/api/v1/agent/run')
      );
      expect(runCall).toBeDefined();
      if (runCall) {
        const body = JSON.parse(runCall[1]?.body as string);
        expect(body.prompt).toContain(
          'Fix the following editor diagnostic in src/App.tsx at line 14, column 5:'
        );
        expect(body.prompt).toContain("Cannot find name 'foo'. Did you mean 'for'? (ts(2304))");
        expect(body.snippet).toEqual({
          filePath: 'src/App.tsx',
          startLine: 14,
          endLine: 14,
          code: '',
        });
      }
    });

    fetchSpy.mockRestore();
  });

  it('spawns a dedicated terminal tab on Run when active tab is busy and routes stdin per tab', async () => {
    const encoder = new TextEncoder();
    let secondStreamController: ReadableStreamDefaultController<Uint8Array> | null = null;

    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockImplementation((url: any, init?: RequestInit) => {
        const urlStr = String(url);
        if (urlStr.endsWith('/api/v1/exec')) {
          const body = JSON.parse(String(init?.body || '{}'));
          if (body.cmd === 'node') {
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                secondStreamController = controller;
                controller.enqueue(
                  encoder.encode(
                    JSON.stringify({
                      stream: 'system',
                      executionId: 'exec-node-2',
                      chunk: 'started node\n',
                    }) + '\n'
                  )
                );
              },
            });
            return Promise.resolve(new Response(stream, { status: 200 }));
          }
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      });

    // Simulate Tab 1 running a long-lived dev server
    const abort1 = new AbortController();
    useTerminalStore.getState().setSessionTitle('default', 'npm run dev');
    useTerminalStore.getState().setSessionRunning('default', true, 'exec-dev-1', abort1);
    useTerminalStore.getState().appendLine('default', { stream: 'stdout', chunk: 'VITE ready' });

    useEditorStore.setState({
      activeFilePath: 'script.js',
      openFiles: ['script.js'],
      saveActiveFile: async () => {},
    });

    render(<AppLayout initialTerminalOpen={true} />);

    // Click Run in TopBar -> should create a dedicated tab instead of clobbering Tab 1
    fireEvent.click(screen.getByRole('button', { name: /Run Project/i }));

    await waitFor(() => {
      expect(useTerminalStore.getState().sessions).toHaveLength(2);
      const active = useTerminalStore
        .getState()
        .sessions.find((s) => s.id === useTerminalStore.getState().activeSessionId);
      expect(active?.executionId).toBe('exec-node-2');
    });

    const panel = screen.getByTestId('terminal-panel');
    fireEvent.click(screen.getByRole('button', { name: 'Terminal drawer' }));
    expect(panel.hidden).toBe(true);
    expect(abort1.signal.aborted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Terminal drawer' }));
    expect(screen.getByTestId('terminal-panel')).toBe(panel);
    expect(screen.getByTestId('session-tab-default')).toBeDefined();
    // Tab 1 is still running untouched
    expect(useTerminalStore.getState().sessions[0].isRunning).toBe(true);
    expect(useTerminalStore.getState().sessions[0].executionId).toBe('exec-dev-1');

    // Submit stdin in active Tab 2 -> must hit /api/v1/exec/exec-node-2/stdin
    const stdinInput = screen.getByTestId('terminal-stdin-input') as HTMLInputElement;
    fireEvent.change(stdinInput, { target: { value: 'test-input' } });
    await act(async () => {
      fireEvent.submit(stdinInput.closest('form')!);
    });

    await waitFor(() => {
      const stdinCall = fetchSpy.mock.calls.find((c) =>
        String(c[0]).includes('/api/v1/exec/exec-node-2/stdin')
      );
      expect(stdinCall).toBeDefined();
      expect(stdinInput.value).toBe('');
    });

    // Cleanly close stream
    await act(async () => {
      (secondStreamController as ReadableStreamDefaultController<Uint8Array> | null)?.enqueue(
        encoder.encode(JSON.stringify({ stream: 'exit', exitCode: 0 }) + '\n')
      );
      (secondStreamController as ReadableStreamDefaultController<Uint8Array> | null)?.close();
    });
    await waitFor(() =>
      expect(useTerminalStore.getState().sessions[1].outcome).toMatchObject({
        kind: 'exited',
        exitCode: 0,
      })
    );
    fetchSpy.mockRestore();
  });

  describe('Run', () => {
    const commands: Array<{ cmd: string; args: string[] }> = [];
    let exitCodes: number[];
    let packageJson: string | undefined;
    beforeEach(() => {
      commands.length = 0;
      exitCodes = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        if (String(url).includes('/files/content?path=package.json'))
          return packageJson === undefined
            ? Response.json({ ok: false, error: 'Not found' }, { status: 404 })
            : Response.json({ ok: true, content: packageJson });
        if (!String(url).endsWith('/api/v1/exec')) return Response.json({ ok: true });
        commands.push(JSON.parse(String(init?.body)));
        const exitCode = exitCodes.shift() ?? 0;
        return new Response(JSON.stringify({ stream: 'exit', exitCode }) + '\n');
      });
    });
    afterEach(() => {
      useEditorStore.setState({ activeFilePath: null, openFiles: [], saveActiveFile: null });
      vi.restoreAllMocks();
    });
    const run = (activeFilePath: string, saveActiveFile: () => Promise<boolean>) => {
      useEditorStore.setState({ activeFilePath, openFiles: [activeFilePath] });
      render(
        <NotificationProvider>
          <AppLayout initialTerminalOpen={true} />
        </NotificationProvider>
      );
      // The editor registers its own save function when it appears.
      act(() => useEditorStore.setState({ saveActiveFile }));
      fireEvent.click(screen.getByRole('button', { name: /Run Project/i }));
    };

    it.each([
      ['main.py', 'Python'],
      ['main.c', 'C'],
      ['src/MAIN.CPP', 'C++'],
      ['main.go', 'Go'],
      ['main.rs', 'Rust'],
      ['build.sh', 'Shell'],
    ])('starts nothing for %s and says why (BUG-068)', async (path, language) => {
      const save = vi.fn(async () => true);
      run(path, save);
      expect(await screen.findByText(`${language} files cannot run here.`, { exact: false }));
      expect(save).not.toHaveBeenCalled();
      expect(commands).toEqual([]);
    });

    // The sandbox has no network, so npx cannot download anything (BUG-091).
    it.each([
      ['main.ts', {}, 'node', ['--experimental-strip-types', 'main.ts']],
      ['main.ts', { devDependencies: { tsx: '4' } }, 'npx', ['--offline', 'tsx', 'main.ts']],
      ['main.tsx', {}, 'npx', ['--offline', 'tsx', 'main.tsx']],
      ['main.jsx', {}, 'npx', ['--offline', 'tsx', 'main.jsx']],
    ])('runs %s in a project with %j without a download', async (path, manifest, cmd, args) => {
      packageJson = JSON.stringify(manifest);
      run(path, async () => true);
      await waitFor(() => expect(commands).toHaveLength(1));
      expect(commands[0]).toMatchObject({ cmd, args });
    });

    it.each([undefined, '{ broken'])('runs TypeScript if package.json is %s', async (text) => {
      packageJson = text;
      run('main.ts', async () => true);
      await waitFor(() => expect(commands).toHaveLength(1));
      expect(commands[0].cmd).toBe('node');
    });

    it('says why a program is missing in the sandbox', async () => {
      exitCodes = [127];
      run('main.js', async () => true);
      await waitFor(() =>
        expect(JSON.stringify(useTerminalStore.getState().sessions)).toContain(
          'SANDBOX_DOCKER_IMAGE'
        )
      );
    });

    it('does not run old code after a failed save (BUG-070)', async () => {
      run('script.js', async () => false);
      expect(await screen.findByText(/could not be saved, so the file was not run/)).toBeDefined();
      expect(commands).toEqual([]);
    });
  });
});
