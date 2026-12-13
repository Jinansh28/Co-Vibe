import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TabManager } from './TabManager.js';
import { useEditorStore } from './useEditorStore.js';

vi.mock('./useEditorStore.js', () => ({
  useEditorStore: Object.assign(vi.fn(), { getState: vi.fn() }),
}));

describe('TabManager', () => {
  const mockSetActiveFile = vi.fn();
  const mockCloseFile = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders tabs based on open files', () => {
    vi.mocked(useEditorStore).mockReturnValue({
      openFiles: ['src/App.tsx', 'src/main.tsx'],
      activeFilePath: 'src/App.tsx',
      setActiveFile: mockSetActiveFile,
      closeFile: mockCloseFile,
    } as any);

    render(<TabManager />);
    expect(screen.getByText('App.tsx')).toBeDefined();
    expect(screen.getByText('main.tsx')).toBeDefined();
  });

  it('calls setActiveFile when a tab is clicked', () => {
    vi.mocked(useEditorStore).mockReturnValue({
      openFiles: ['src/App.tsx', 'src/main.tsx'],
      activeFilePath: 'src/App.tsx',
      setActiveFile: mockSetActiveFile,
      closeFile: mockCloseFile,
    } as any);

    render(<TabManager />);
    fireEvent.click(screen.getByText('main.tsx'));
    expect(mockSetActiveFile).toHaveBeenCalledWith('src/main.tsx');
  });

  it('calls closeFile when tab close button is clicked', () => {
    vi.mocked(useEditorStore).mockReturnValue({
      openFiles: ['src/App.tsx'],
      activeFilePath: 'src/App.tsx',
      setActiveFile: mockSetActiveFile,
      closeFile: mockCloseFile,
    } as any);

    render(<TabManager />);
    const closeButtons = screen.getAllByRole('button', { name: /close tab/i });
    fireEvent.click(closeButtons[0]);
    expect(mockCloseFile).toHaveBeenCalledWith('src/App.tsx');
  });

  it('asks before closing a dirty tab and can cancel or discard', () => {
    vi.mocked(useEditorStore).mockReturnValue({
      openFiles: ['src/App.tsx'],
      activeFilePath: 'src/App.tsx',
      setActiveFile: mockSetActiveFile,
      closeFile: mockCloseFile,
      files: { 'src/App.tsx': { state: 'ready', dirty: true, saving: false } },
    } as any);
    render(<TabManager />);
    expect(screen.getByLabelText('Unsaved changes')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Close Tab/i }));
    expect(mockCloseFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockCloseFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Close Tab/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Close without saving' }));
    expect(mockCloseFile).toHaveBeenCalledWith('src/App.tsx');
  });
  it('closes a dirty tab only after saving all current changes', async () => {
    const path = 'src/App.tsx';
    const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.mocked(useEditorStore).mockReturnValue({
      openFiles: [path],
      activeFilePath: path,
      setActiveFile: mockSetActiveFile,
      closeFile: mockCloseFile,
      saveFile: save,
      files: { [path]: { state: 'ready', dirty: true, saving: false } },
    } as any);
    vi.mocked(useEditorStore.getState).mockReturnValue({
      files: { [path]: { dirty: false } },
    } as any);
    render(<TabManager />);
    fireEvent.click(screen.getByRole('button', { name: /Close Tab/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save and close' }));
    await screen.findByRole('alert');
    expect(mockCloseFile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save and close' }));
    await waitFor(() => expect(mockCloseFile).toHaveBeenCalledWith(path));
  });
  it('shows a saving indicator and disables closing during a save', () => {
    vi.mocked(useEditorStore).mockReturnValue({
      openFiles: ['src/App.tsx'],
      activeFilePath: 'src/App.tsx',
      setActiveFile: mockSetActiveFile,
      closeFile: mockCloseFile,
      files: { 'src/App.tsx': { state: 'ready', dirty: true, saving: true } },
    } as any);
    render(<TabManager />);
    expect(screen.getByTitle('Saving')).toBeDefined();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Close Tab/i }).disabled).toBe(
      true
    );
  });
});
