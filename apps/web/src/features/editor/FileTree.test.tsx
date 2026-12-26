// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import { FileTree, type FileItem } from './FileTree.js';

const mockState = {
  fileTree: [] as FileItem[],
  isLoading: false,
  error: null as string | null,
  fetchTree: vi.fn(),
  createFileOrFolder: vi.fn().mockResolvedValue(undefined),
  deleteFileOrFolder: vi.fn().mockResolvedValue(undefined),
};

const mockOpenFile = vi.fn();
const mockCloseFile = vi.fn();

vi.mock('./useFiles.js', async (original) => ({
  ...(await original<typeof import('./useFiles.js')>()),
  useFiles: () => mockState,
}));

vi.mock('./useEditorStore.js', () => ({
  useEditorStore: () => ({
    activeFilePath: 'src/index.ts',
    openFiles: ['src/index.ts', 'src/utils.ts'],
    openFile: mockOpenFile,
    closeFile: mockCloseFile,
  }),
}));

describe('FileTree Workspace Header & Interactions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockState.fileTree = [];
    mockState.isLoading = false;
    mockState.error = null;
  });

  it('displays active workspaceName in header instead of hardcoded Co-Vibe Monorepo', () => {
    render(<FileTree workspaceId="ws-123" workspaceName="Billing Service" />);
    const header = screen.getByTestId('filetree-workspace-header');
    expect(header.textContent).toBe('Billing Service');
    expect(screen.queryByText('Co-Vibe Monorepo')).toBeNull();
  });

  it('falls back to workspaceId or Workspace when workspaceName is omitted', () => {
    const { rerender } = render(<FileTree workspaceId="ws-456" />);
    expect(screen.getByTestId('filetree-workspace-header').textContent).toBe('ws-456');

    rerender(<FileTree />);
    expect(screen.getByTestId('filetree-workspace-header').textContent).toBe('Workspace');
  });

  it('distinguishes loading and empty file lists', () => {
    mockState.isLoading = true;
    const view = render(<FileTree />);
    expect(screen.getByText('Loading workspace files…')).toBeDefined();
    expect(screen.queryByText('No files in workspace')).toBeNull();
    mockState.isLoading = false;
    view.rerender(<FileTree />);
    expect(screen.getByText('No files in workspace')).toBeDefined();
  });
  it('renders folders/files, toggles folder expansion, opens files, and creates/deletes entries', async () => {
    mockState.fileTree = [
      {
        id: 'src',
        name: 'src',
        type: 'folder',
        children: [{ id: 'src/index.ts', name: 'index.ts', type: 'file' }],
      },
      { id: 'README.md', name: 'README.md', type: 'file' },
    ];
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<FileTree workspaceId="ws-1" workspaceName="Demo" />);

    // Expand folder and open nested file
    const folder = screen.getByRole('button', { name: 'src' });
    expect(folder.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(folder);
    expect(screen.queryByText('index.ts')).toBeNull();
    fireEvent.keyDown(folder, { key: 'ArrowRight' });
    const nestedFile = screen.getByText('index.ts');
    fireEvent.click(nestedFile);
    expect(mockOpenFile).toHaveBeenCalledWith('src/index.ts');

    // Start creating a new file via header button
    fireEvent.click(screen.getByRole('button', { name: 'New File' }));
    const input = document.querySelector('input[type="text"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    fireEvent.change(input, { target: { value: 'app.ts' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(mockState.createFileOrFolder).toHaveBeenCalledWith('app.ts', 'file');
    });

    // Start creating a folder and cancel with Escape
    fireEvent.click(screen.getByRole('button', { name: 'New Folder' }));
    const folderInput = document.querySelector('input[type="text"]') as HTMLInputElement;
    fireEvent.keyDown(folderInput, { key: 'Escape' });
    expect(document.querySelector('input[type="text"]')).toBeNull();

    // Refresh button invokes fetchTree
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Explorer' }));
    expect(mockState.fetchTree).toHaveBeenCalled();

    // Hover and delete README.md
    const readmeLabel = screen.getByText('README.md');
    fireEvent.click(
      within(readmeLabel.closest('.ed-tree-row') as HTMLElement).getByTitle('Delete file')
    );
    await waitFor(() => {
      expect(mockState.deleteFileOrFolder).toHaveBeenCalledWith('README.md');
      expect(mockCloseFile).toHaveBeenCalledWith('README.md');
    });
  });

  // BUG-050: an editor's list came only from their own computer.
  it("shows an editor the files of other people that are not on the editor's computer", () => {
    mockState.fileTree = [
      { id: 'mine.ts', name: 'mine.ts', type: 'file' },
      {
        id: 'src',
        name: 'src',
        type: 'folder',
        children: [{ id: 'src/index.ts', name: 'index.ts', type: 'file' }],
      },
    ];
    render(<FileTree sharedFiles={['mine.ts', 'src/index.ts', 'theirs.ts', '../outside.ts']} />);
    const shared = within(screen.getByRole('group', { name: 'Shared, not on this computer' }));
    expect(shared.getAllByRole('button').map((button) => button.title)).toEqual(['theirs.ts']);
    expect(screen.getAllByText('mine.ts')).toHaveLength(1);
    fireEvent.click(shared.getByText('theirs.ts'));
    expect(mockOpenFile).toHaveBeenCalledWith('theirs.ts');
  });

  it('shows shared files also without a runtime, and nothing extra without shared files', () => {
    mockState.error = 'Failed to fetch';
    const view = render(<FileTree sharedFiles={['src/theirs.ts']} />);
    expect(screen.getByRole('alert').textContent).toContain('Could not load files.');
    const shared = within(screen.getByRole('group', { name: 'Shared, not on this computer' }));
    expect(shared.getByText('theirs.ts')).toBeDefined();
    view.rerender(<FileTree sharedFiles={[]} />);
    expect(screen.queryByRole('group', { name: 'Shared, not on this computer' })).toBeNull();
    // A viewer has only the shared list, so it needs no second one.
    view.rerender(<FileTree readOnly sharedFiles={['theirs.ts']} />);
    expect(screen.getAllByText('theirs.ts')).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'Shared, not on this computer' })).toBeNull();
  });
});
