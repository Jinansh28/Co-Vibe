// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ProjectCard } from './ProjectCard.js';

describe('ProjectCard Component', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders owner role badge, singular workspace count, and copies join code with temporary feedback', async () => {
    const onOpenWorkspace = vi.fn();
    render(
      <ProjectCard
        project={{
          id: 'proj-1',
          name: 'Alpha App',
          description: 'Collaborative editor',
          createdAt: '2026-05-01T12:00:00Z',
          role: 'owner',
          workspaceCount: 1,
          activeWorkspaceId: 'ws-1',
          joinCode: 'JOIN99',
        }}
        onOpenWorkspace={onOpenWorkspace}
      />
    );

    expect(screen.getByText('owner')).toBeDefined();
    expect(screen.getByText('Collaborative editor')).toBeDefined();
    expect(screen.getByText(/1 workspace$/)).toBeDefined();

    const copyBtn = screen.getByRole('button', { name: 'Copy collaboration code JOIN99' });
    await act(async () => fireEvent.click(copyBtn));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('JOIN99');
    expect(screen.getByText('Copied!')).toBeDefined();

    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(screen.getByText('Code: JOIN99')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Open workspace for Alpha App' }));
    expect(onOpenWorkspace).toHaveBeenCalledWith('proj-1', 'ws-1');
  });

  it('renders editor/viewer fallback states without joinCode and multiple workspaces', () => {
    const onOpenWorkspace = vi.fn();
    const { rerender } = render(
      <ProjectCard
        project={{
          id: 'proj-2',
          name: 'Beta Service',
          createdAt: '',
          role: 'editor',
          workspaceCount: 3,
        }}
        onOpenWorkspace={onOpenWorkspace}
      />
    );

    expect(screen.getByText('editor')).toBeDefined();
    expect(screen.getByText('No description provided.')).toBeDefined();
    expect(screen.getByText('Created Recent')).toBeDefined();
    expect(screen.getByText(/3 workspaces/)).toBeDefined();

    rerender(
      <ProjectCard
        project={{
          id: 'proj-3',
          name: 'Gamma ReadOnly',
          createdAt: '',
          role: 'viewer',
        }}
        onOpenWorkspace={onOpenWorkspace}
      />
    );
    expect(screen.getByText('viewer')).toBeDefined();
  });
});
