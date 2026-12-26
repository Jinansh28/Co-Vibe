// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import { EditorPane } from './EditorPane.js';
import { useEditorStore } from '../../features/editor/useEditorStore.js';
import * as monaco from 'monaco-editor';

// Mock MonacoEditor component so we can capture onMount and test action registration
let capturedOnMount: ((editor: any, monacoInstance: any) => void) | null = null;

vi.mock('../../features/editor/MonacoEditor.js', () => ({
  MonacoEditor: ({ onMount, filePath }: any) => {
    capturedOnMount = onMount;
    return (
      <div data-testid="monaco-editor-container" data-filepath={filePath}>
        Monaco Editor Placeholder
      </div>
    );
  },
}));

vi.mock('../../features/auth/useAuth.js', () => ({
  useAuth: () => ({ user: { email: 'developer@example.com' } }),
}));

vi.mock('../../features/collaboration/useCollaboration.js', () => ({
  useCollaboration: () => ({ connected: true }),
}));

const mockSaveFileContent = vi.fn();
const mockGetFileContent = vi.fn();
const usedWorkspaces = vi.hoisted(() => new Set<unknown>());
vi.mock('../../features/editor/useFiles.js', () => ({
  useFiles: (workspaceId?: string) => {
    usedWorkspaces.add(workspaceId);
    return { saveFileContent: mockSaveFileContent, getFileContent: mockGetFileContent };
  },
}));

const mockShowNotification = vi.fn();
vi.mock('../../context/NotificationContext.js', () => ({
  useOptionalNotification: () => ({
    showNotification: mockShowNotification,
  }),
}));

describe('EditorPane Inline Code Action Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedOnMount = null;
    useEditorStore.setState({
      files: {},
      activeFilePath: 'src/auth/service.ts',
      openFiles: ['src/auth/service.ts'],
    });
  });

  function setupMockEditor() {
    const actions: any[] = [];
    const commands: any[] = [];
    const cursorListeners: Array<
      (e: { position: { lineNumber: number; column: number } }) => void
    > = [];
    const cursorDispose = vi.fn();
    const selectionListeners: Array<() => void> = [];
    let currentSelection = {
      startLineNumber: 10,
      startColumn: 1,
      endLineNumber: 15,
      endColumn: 30,
      isEmpty: () => false,
      getEndPosition: () => ({ lineNumber: 15, column: 30 }),
    };

    const mockModel = {
      getValueInRange: vi.fn().mockReturnValue('export function authenticate() { return true; }'),
      getLineMaxColumn: vi.fn().mockReturnValue(50),
    };

    const mockEditor = {
      addAction: vi.fn((config) => actions.push(config)),
      addCommand: vi.fn((keybinding, handler) => commands.push({ keybinding, handler })),
      getSelection: vi.fn(() => currentSelection),
      setSelection: vi.fn((sel) => {
        currentSelection = {
          ...sel,
          isEmpty: () => false,
          getEndPosition: () => ({ lineNumber: sel.endLineNumber, column: sel.endColumn }),
        };
      }),
      getPosition: vi.fn(() => ({ lineNumber: 12, column: 5 })),
      getModel: vi.fn(() => mockModel),
      getScrolledVisiblePosition: vi.fn(() => ({ top: 150, left: 100, height: 20 })),
      getValue: vi.fn(() => '// file content'),
      onDidChangeCursorSelection: vi.fn((listener) => {
        selectionListeners.push(listener);
        return { dispose: vi.fn() };
      }),
      onMouseDown: vi.fn(() => ({ dispose: vi.fn() })),
      onDidChangeCursorPosition: vi.fn((cb) => {
        cursorListeners.push(cb);
        return { dispose: cursorDispose };
      }),
    };

    return {
      mockEditor,
      actions,
      commands,
      mockModel,
      cursorListeners,
      cursorDispose,
      selectionListeners,
    };
  }

  it('registers inline-code-action with Ctrl+K shortcut on Monaco mount', () => {
    render(<EditorPane />);

    const { mockEditor, actions } = setupMockEditor();
    expect(capturedOnMount).not.toBeNull();

    act(() => {
      capturedOnMount!(mockEditor, monaco);
    });

    expect(mockEditor.addAction).toHaveBeenCalled();
    const actionConfig = actions.find((a) => a.id === 'inline-code-action');
    expect(actionConfig).toBeDefined();
    expect(actionConfig.label).toBe('AI: Code Action / Explain / Refactor');
    expect(actionConfig.keybindings).toBeDefined();
  });

  it('mounts InlineActionBubble when action runs with active selection', () => {
    render(<EditorPane />);

    const { mockEditor, actions } = setupMockEditor();
    act(() => {
      capturedOnMount!(mockEditor, monaco);
    });

    const actionConfig = actions.find((a) => a.id === 'inline-code-action');
    expect(screen.queryByTestId('inline-action-bubble')).toBeNull();

    // Trigger action run
    act(() => {
      actionConfig.run(mockEditor);
    });

    const bubble = screen.getByTestId('inline-action-bubble');
    expect(bubble).toBeDefined();

    const badge = screen.getByTestId('inline-action-badge');
    expect(badge.textContent).toContain('src/auth/service.ts');
    expect(badge.textContent).toContain('Lines 10-15');
  });

  it('gracefully selects current line when no text is highlighted before running action', () => {
    render(<EditorPane />);

    const { mockEditor, actions, mockModel } = setupMockEditor();
    // Simulate empty selection
    mockEditor.getSelection = vi.fn().mockReturnValueOnce({
      isEmpty: () => true,
    } as any);

    act(() => {
      capturedOnMount!(mockEditor, monaco);
    });

    const actionConfig = actions.find((a) => a.id === 'inline-code-action');

    act(() => {
      actionConfig.run(mockEditor);
    });

    // Verify setSelection was called to select the line
    expect(mockEditor.setSelection).toHaveBeenCalled();
    expect(screen.getByTestId('inline-action-bubble')).toBeDefined();
  });

  it('shows contextual actions on a selection without stealing focus and dismisses on clearing', () => {
    render(<EditorPane />);
    const { mockEditor, selectionListeners } = setupMockEditor();
    act(() => capturedOnMount!(mockEditor, monaco));
    act(() => selectionListeners[0]());
    const input = screen.getByTestId('inline-action-input');
    expect(document.activeElement).not.toBe(input);
    mockEditor.getSelection.mockReturnValueOnce({ isEmpty: () => true } as any);
    act(() => selectionListeners[0]());
    expect(screen.queryByTestId('inline-action-bubble')).toBeNull();
  });
  it('saves the captured model contents and keeps further edits dirty', async () => {
    const path = 'src/auth/service.ts';
    const model = monaco.editor.createModel('initial', 'typescript', monaco.Uri.parse(path));
    const { mockEditor } = setupMockEditor();
    mockEditor.getModel.mockReturnValue(model as any);
    useEditorStore
      .getState()
      .setFileStatus(path, { state: 'ready', savedContent: 'initial', dirty: true });
    let finish!: () => void;
    mockSaveFileContent.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    render(<EditorPane />);
    act(() => capturedOnMount!(mockEditor, monaco));
    let save!: Promise<boolean>;
    act(() => {
      save = useEditorStore.getState().saveFile!(path);
    });
    expect(useEditorStore.getState().files[path].saving).toBe(true);
    expect(mockSaveFileContent).toHaveBeenCalledWith(path, 'initial');
    model.setValue('newer edit');
    await act(async () => {
      finish();
      expect(await save).toBe(true);
    });
    expect(useEditorStore.getState().files[path]).toMatchObject({
      dirty: true,
      saving: false,
      savedContent: 'initial',
    });
    mockSaveFileContent.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      expect(await useEditorStore.getState().saveFile!(path)).toBe(false);
    });
    expect(useEditorStore.getState().files[path].dirty).toBe(true);
  });

  it('saves the file that is open now, in its own workspace (BUG-008, BUG-009)', async () => {
    usedWorkspaces.clear();
    const paths = ['src/first.ts', 'src/second.ts'];
    const models = paths.map((path) =>
      monaco.editor.createModel(`text of ${path}`, 'typescript', monaco.Uri.parse(path))
    );
    const { mockEditor, commands } = setupMockEditor();
    mockEditor.getModel.mockReturnValue(models[0] as any);
    useEditorStore.setState({ openFiles: paths, activeFilePath: paths[0] });
    for (const path of paths)
      useEditorStore.getState().setFileStatus(path, { state: 'ready', dirty: true });
    mockSaveFileContent.mockResolvedValue(undefined);

    const view = render(<EditorPane workspaceId="workspace-1" />);
    act(() => capturedOnMount!(mockEditor, monaco));
    // Monaco keeps the command of its first mount, when the first file was open.
    const save = commands.find(
      ({ keybinding }) => keybinding === (monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS)
    );
    mockEditor.getModel.mockReturnValue(models[1] as any);
    act(() => useEditorStore.setState({ activeFilePath: paths[1] }));
    await act(async () => save.handler());

    expect(mockSaveFileContent.mock.calls).toEqual([[paths[1], `text of ${paths[1]}`]]);
    expect([...usedWorkspaces]).toEqual(['workspace-1']);
    view.unmount();
    for (const model of models) model.dispose();
  });

  it('calls onTriggerCodeAction callback when preset action pill is clicked in bubble', () => {
    const handleTriggerCodeAction = vi.fn();
    render(<EditorPane onTriggerCodeAction={handleTriggerCodeAction} />);

    const { mockEditor, actions } = setupMockEditor();
    act(() => {
      capturedOnMount!(mockEditor, monaco);
    });

    const actionConfig = actions.find((a) => a.id === 'inline-code-action');
    act(() => {
      actionConfig.run(mockEditor);
    });

    // Bubble is open, click Explain
    const explainBtn = screen.getByTestId('quick-action-explain');
    fireEvent.click(explainBtn);

    expect(handleTriggerCodeAction).toHaveBeenCalledTimes(1);
    expect(handleTriggerCodeAction).toHaveBeenCalledWith({
      snippet: {
        filePath: 'src/auth/service.ts',
        startLine: 10,
        endLine: 15,
        code: 'export function authenticate() { return true; }',
      },
      prompt: 'Explain what this code does and highlight edge cases.',
      actionType: 'explain',
    });

    // Bubble is dismissed after submission
    expect(screen.queryByTestId('inline-action-bubble')).toBeNull();
  });

  it('calls onTriggerCodeAction when custom prompt is submitted from bubble', () => {
    const handleTriggerCodeAction = vi.fn();
    render(<EditorPane onTriggerCodeAction={handleTriggerCodeAction} />);

    const { mockEditor, actions } = setupMockEditor();
    act(() => {
      capturedOnMount!(mockEditor, monaco);
    });

    const actionConfig = actions.find((a) => a.id === 'inline-code-action');
    act(() => {
      actionConfig.run(mockEditor);
    });

    const input = screen.getByTestId('inline-action-input');
    fireEvent.change(input, { target: { value: 'Add error handling for invalid token' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    expect(handleTriggerCodeAction).toHaveBeenCalledTimes(1);
    expect(handleTriggerCodeAction).toHaveBeenCalledWith({
      snippet: {
        filePath: 'src/auth/service.ts',
        startLine: 10,
        endLine: 15,
        code: 'export function authenticate() { return true; }',
      },
      prompt: 'Add error handling for invalid token',
      actionType: 'custom',
    });

    expect(screen.queryByTestId('inline-action-bubble')).toBeNull();
  });

  it('dismisses bubble when close button or Escape is triggered', () => {
    render(<EditorPane />);

    const { mockEditor, actions } = setupMockEditor();
    act(() => {
      capturedOnMount!(mockEditor, monaco);
    });

    const actionConfig = actions.find((a) => a.id === 'inline-code-action');
    act(() => {
      actionConfig.run(mockEditor);
    });

    expect(screen.getByTestId('inline-action-bubble')).toBeDefined();

    const closeBtn = screen.getByTestId('inline-action-close-btn');
    fireEvent.click(closeBtn);

    expect(screen.queryByTestId('inline-action-bubble')).toBeNull();
  });

  it('tracks live cursor position and displays dynamic git branch without hardcoded main*', () => {
    const { rerender } = render(<EditorPane branchName="feat/task-058" isGitDirty={false} />);

    expect(screen.getByTestId('editor-git-branch').textContent).toBe('feat/task-058');

    const { mockEditor, cursorListeners } = setupMockEditor();
    act(() => {
      capturedOnMount!(mockEditor, monaco);
    });

    // Initial position read from editor.getPosition()
    expect(screen.getByTestId('editor-cursor-position').textContent).toBe('Ln 12, Col 5');

    // Cursor movement updates status bar
    act(() => {
      for (const listener of cursorListeners) {
        listener({ position: { lineNumber: 42, column: 18 } });
      }
    });
    expect(screen.getByTestId('editor-cursor-position').textContent).toBe('Ln 42, Col 18');

    // Dirty flag appends * only when dirty
    rerender(<EditorPane branchName="feat/task-058" isGitDirty={true} />);
    expect(screen.getByTestId('editor-git-branch').textContent).toBe('feat/task-058*');

    // Clearing activeFilePath resets cursor position to Ln 1, Col 1
    act(() => {
      useEditorStore.setState({ activeFilePath: null });
    });
    expect(screen.getByTestId('editor-cursor-position').textContent).toBe('Ln 1, Col 1');
  });
});
