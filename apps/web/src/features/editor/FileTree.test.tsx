// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { FileTree } from './FileTree.js';

vi.mock('./useFiles.js', () => ({
  useFiles: () => ({
    fileTree: [],
    fetchTree: vi.fn(),
    createFileOrFolder: vi.fn(),
    deleteFileOrFolder: vi.fn(),
  }),
}));

describe('FileTree Workspace Header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
});
