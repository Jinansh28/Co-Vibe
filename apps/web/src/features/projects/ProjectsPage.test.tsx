import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProjectsPage } from './ProjectsPage.js';
import { NotificationProvider } from '../../context/NotificationContext.js';
import { AuthProvider } from '../auth/AuthProvider.js';

// Mock Supabase client
vi.mock('../../lib/supabaseClient.js', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: {
          session: {
            user: { id: 'test-user-123', email: 'test@co-vibe.dev' },
            access_token: 'fake-jwt-token',
          },
        },
        error: null,
      }),
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
  },
}));

const renderWithProviders = (ui: React.ReactElement) => {
  return render(
    <NotificationProvider>
      <AuthProvider>{ui}</AuthProvider>
    </NotificationProvider>
  );
};

describe('ProjectsPage Component', () => {
  const initialProjects = [
    {
      id: 'proj-1',
      name: 'Alpha Project',
      description: 'First test workspace project',
      createdAt: '2026-09-18T00:00:00.000Z',
      role: 'owner' as const,
      workspaceCount: 2,
      activeWorkspaceId: 'ws-1',
    },
    {
      id: 'proj-2',
      name: 'Beta Workspace',
      description: 'Second test workspace project',
      createdAt: '2026-09-18T00:00:00.000Z',
      role: 'editor' as const,
      workspaceCount: 1,
      activeWorkspaceId: 'ws-2',
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders dashboard header and project cards', async () => {
    await act(async () => {
      renderWithProviders(<ProjectsPage initialProjects={initialProjects} />);
    });

    expect(screen.getByTestId('projects-page')).toBeDefined();
    expect(screen.getByText('Alpha Project')).toBeDefined();
    expect(screen.getByText('Beta Workspace')).toBeDefined();
    expect(screen.getByTestId('create-project-btn')).toBeDefined();
  });

  it('filters project cards by search input query', async () => {
    await act(async () => {
      renderWithProviders(<ProjectsPage initialProjects={initialProjects} />);
    });

    const searchInput = screen.getByTestId('project-search-input');
    await act(async () => {
      fireEvent.change(searchInput, { target: { value: 'Alpha' } });
    });

    expect(screen.getByText('Alpha Project')).toBeDefined();
    expect(screen.queryByText('Beta Workspace')).toBeNull();
  });

  it('opens CreateProjectModal when Create Project button is clicked', async () => {
    await act(async () => {
      renderWithProviders(<ProjectsPage initialProjects={initialProjects} />);
    });

    expect(screen.queryByTestId('create-project-modal')).toBeNull();

    const createBtn = screen.getByTestId('create-project-btn');
    await act(async () => {
      fireEvent.click(createBtn);
    });

    expect(screen.getByTestId('create-project-modal')).toBeDefined();
    expect(screen.getByLabelText(/Project Name/i)).toBeDefined();
  });

  it('creates a project when modal form is submitted', async () => {
    const handleOpenWorkspace = vi.fn();

    await act(async () => {
      renderWithProviders(
        <ProjectsPage initialProjects={[]} onOpenWorkspace={handleOpenWorkspace} />
      );
    });

    // Verify empty state
    expect(screen.getByTestId('empty-projects-state')).toBeDefined();

    // Open modal
    const createBtn = screen.getByTestId('create-project-btn');
    await act(async () => {
      fireEvent.click(createBtn);
    });

    // Fill form
    const nameInput = screen.getByLabelText(/Project Name/i);
    const descInput = screen.getByLabelText(/Description/i);

    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'New Gamma Project' } });
      fireEvent.change(descInput, { target: { value: 'Gamma project description' } });
    });

    // Submit form
    const submitBtn = screen.getByTestId('create-project-submit-btn');
    await act(async () => {
      fireEvent.click(submitBtn);
    });

    // Verify new card is displayed
    await waitFor(() => {
      expect(screen.getByText('New Gamma Project')).toBeDefined();
    });

    // Verify onOpenWorkspace callback was invoked
    expect(handleOpenWorkspace).toHaveBeenCalledTimes(1);
  });

  it('invokes onOpenWorkspace callback when Open Workspace button is clicked', async () => {
    const handleOpenWorkspace = vi.fn();

    await act(async () => {
      renderWithProviders(
        <ProjectsPage initialProjects={initialProjects} onOpenWorkspace={handleOpenWorkspace} />
      );
    });

    const openBtns = screen.getAllByRole('button', { name: /Open Workspace/i });
    expect(openBtns.length).toBeGreaterThan(0);

    await act(async () => {
      fireEvent.click(openBtns[0]);
    });

    expect(handleOpenWorkspace).toHaveBeenCalledWith('proj-1', 'ws-1');
  });

  it('includes repoUrl from CreateProjectModal in POST /api/v1/projects payload', async () => {
    const originalFetch = global.fetch;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        project: {
          id: 'proj-repo-1',
          name: 'Imported Repo Project',
          description: 'Cloned from GitHub',
          createdAt: '2026-11-27T00:00:00.000Z',
        },
        member: { role: 'owner' },
      }),
    });
    global.fetch = fetchMock as any;

    try {
      await act(async () => {
        renderWithProviders(<ProjectsPage initialProjects={[]} />);
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('create-project-btn'));
      });

      await act(async () => {
        fireEvent.change(screen.getByLabelText(/Project Name/i), {
          target: { value: 'Imported Repo Project' },
        });
        fireEvent.change(screen.getByLabelText(/Description/i), {
          target: { value: 'Cloned from GitHub' },
        });
        fireEvent.change(screen.getByLabelText(/Import GitHub Repository/i), {
          target: { value: 'https://github.com/co-vibe/demo-repo' },
        });
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('create-project-submit-btn'));
      });

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/v1/projects',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({
              name: 'Imported Repo Project',
              description: 'Cloned from GitHub',
              repoUrl: 'https://github.com/co-vibe/demo-repo',
            }),
          })
        );
      });
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('uses VITE_API_URL when configured for project API requests', async () => {
    vi.stubEnv('VITE_API_URL', 'https://co-vibe-api.workers.dev/');
    const originalFetch = global.fetch;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ projects: [] }),
    });
    global.fetch = fetchMock as any;

    try {
      await act(async () => {
        renderWithProviders(<ProjectsPage />);
      });

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          'https://co-vibe-api.workers.dev/api/v1/projects',
          expect.objectContaining({
            headers: expect.objectContaining({
              Authorization: 'Bearer fake-jwt-token',
            }),
          })
        );
      });
    } finally {
      vi.unstubAllEnvs();
      global.fetch = originalFetch;
    }
  });

  it.each([
    ['service failure', 503, {}],
    ['missing list', 200, {}],
    ['invalid workspace identity', 200, { workspaces: [{ id: 'invalid' }] }],
  ] as const)('does not create a workspace after %s on open', async (_case, status, body) => {
    const project = {
      id: '896b77e1-712c-4844-af4e-2d7f518a81cc',
      name: 'Existing project',
      createdAt: '2026-12-16',
      role: 'owner' as const,
      workspaceCount: 1,
    };
    const open = vi.fn();
    const request = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async () => Response.json(body, { status }));
    try {
      renderWithProviders(<ProjectsPage initialProjects={[project]} onOpenWorkspace={open} />);
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Open workspace for Existing project' })
        );
      });
      expect(request.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET']);
      expect(open).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });

  it('creates a real workspace UUID instead of synthesizing ws-<projectId> on project create', async () => {
    const projectUuid = '896b77e1-712c-4844-af4e-2d7f518a81cc';
    const workspaceUuid = '11111111-2222-4333-8444-555555555555';
    const handleOpenWorkspace = vi.fn();
    const originalFetch = global.fetch;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      if (url === '/api/v1/projects' && method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            project: {
              id: projectUuid,
              name: 'Real UUID Project',
              description: 'Uses real workspace UUID',
              createdAt: '2026-12-16T00:00:00.000Z',
            },
            member: { role: 'owner' },
          }),
        } as Response;
      }
      if (url === `/api/v1/projects/${projectUuid}/workspaces` && method === 'GET') {
        return {
          ok: true,
          json: async () => ({ workspaces: [] }),
        } as Response;
      }
      if (url === `/api/v1/projects/${projectUuid}/workspaces` && method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            workspace: {
              id: workspaceUuid,
              projectId: projectUuid,
              name: 'Main Workspace',
              activeBranch: 'main',
            },
          }),
        } as Response;
      }
      return { ok: true, json: async () => ({ projects: [] }) } as Response;
    });
    global.fetch = fetchMock as any;

    try {
      await act(async () => {
        renderWithProviders(
          <ProjectsPage initialProjects={[]} onOpenWorkspace={handleOpenWorkspace} />
        );
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('create-project-btn'));
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText(/Project Name/i), {
          target: { value: 'Real UUID Project' },
        });
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId('create-project-submit-btn'));
      });

      await waitFor(() => {
        expect(handleOpenWorkspace).toHaveBeenCalledWith(projectUuid, workspaceUuid);
      });
      expect(handleOpenWorkspace).not.toHaveBeenCalledWith(projectUuid, `ws-${projectUuid}`);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('resolves existing workspace UUID on join and strips stale ws- IDs from localStorage cache', async () => {
    const projectUuid = '896b77e1-712c-4844-af4e-2d7f518a81cc';
    const workspaceUuid = '22222222-3333-4444-8555-666666666666';
    const handleOpenWorkspace = vi.fn();
    const originalFetch = global.fetch;

    localStorage.setItem(
      'co_vibe_projects_cache',
      JSON.stringify([
        {
          id: projectUuid,
          name: 'Cached Stale Project',
          createdAt: '2026-12-16T00:00:00.000Z',
          role: 'owner',
          workspaceCount: 1,
          activeWorkspaceId: `ws-${projectUuid}`,
        },
      ])
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      if (url === '/api/v1/projects' && method === 'GET') {
        return {
          ok: false,
          json: async () => ({}),
        } as Response;
      }
      if (url === `/api/v1/projects/${projectUuid}/workspaces` && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            workspaces: [{ id: workspaceUuid, projectId: projectUuid, name: 'Main Workspace' }],
          }),
        } as Response;
      }
      if (url === '/api/v1/projects/join' && method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            project: {
              id: projectUuid,
              name: 'Cached Stale Project',
              createdAt: '2026-12-16T00:00:00.000Z',
              joinCode: 'ABC123',
            },
            member: { role: 'editor' },
          }),
        } as Response;
      }
      return { ok: false, json: async () => ({}) } as Response;
    });
    global.fetch = fetchMock as any;

    try {
      await act(async () => {
        renderWithProviders(<ProjectsPage onOpenWorkspace={handleOpenWorkspace} />);
      });

      const cachedAfterSanitize = JSON.parse(
        localStorage.getItem('co_vibe_projects_cache') || '[]'
      );
      expect(cachedAfterSanitize[0].activeWorkspaceId).toBeUndefined();

      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Open workspace for Cached Stale Project' })
        );
      });

      await waitFor(() => {
        expect(handleOpenWorkspace).toHaveBeenCalledWith(projectUuid, workspaceUuid);
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId('join-project-btn'));
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText(/Collaboration Code/i), {
          target: { value: 'ABC123' },
        });
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId('join-project-submit-btn'));
      });

      await waitFor(() => {
        expect(handleOpenWorkspace).toHaveBeenCalledTimes(2);
      });
      expect(handleOpenWorkspace).toHaveBeenNthCalledWith(2, projectUuid, workspaceUuid);
    } finally {
      localStorage.removeItem('co_vibe_projects_cache');
      global.fetch = originalFetch;
    }
  });
});
