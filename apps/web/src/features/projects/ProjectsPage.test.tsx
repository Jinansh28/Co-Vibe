import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProjectsPage } from './ProjectsPage.js';
import { projectCacheKey } from './projectCache.js';
import { NotificationProvider } from '../../context/NotificationContext.js';
import { AuthProvider } from '../auth/AuthProvider.js';
import { AuthError } from '@supabase/supabase-js';
import { supabase } from '../../lib/supabaseClient.js';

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
    sessionStorage.clear();
    localStorage.removeItem('co_vibe_projects_cache');
    vi.clearAllMocks();
  });

  it('says why signing out failed (BUG-076)', async () => {
    vi.mocked(supabase.auth.signOut).mockResolvedValueOnce({
      error: new AuthError('The connection was lost'),
    });
    await act(async () => {
      renderWithProviders(<ProjectsPage initialProjects={initialProjects} />);
    });
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Sign Out', hidden: true }))
    );
    // Nothing was removed here, so it must not claim that the person is signed out.
    expect(screen.getByText('Could not sign out: The connection was lost')).toBeTruthy();
  });

  it('says that only other devices may still be signed in, if this browser is signed out (BUG-102)', async () => {
    vi.mocked(supabase.auth.signOut).mockImplementationOnce(async () => {
      // The library forgets the session here before it returns the error.
      for (const [listener] of vi.mocked(supabase.auth.onAuthStateChange).mock.calls)
        void listener('SIGNED_OUT', null);
      return { error: new AuthError('The connection was lost') };
    });
    await act(async () => {
      renderWithProviders(<ProjectsPage initialProjects={initialProjects} />);
    });
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Sign Out', hidden: true }))
    );
    expect(
      screen.getByText(/^You are signed out in this browser.*The connection was lost$/)
    ).toBeTruthy();
    expect(screen.queryByText(/Could not sign out/)).toBeNull();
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

  it('filters by membership and restores the home list', async () => {
    await act(async () => {
      renderWithProviders(<ProjectsPage initialProjects={initialProjects} />);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Shared Projects' }));
    expect(screen.queryByText('Alpha Project')).toBeNull();
    expect(screen.getByText('Beta Workspace')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'My Projects' }));
    expect(screen.getByText('Alpha Project')).toBeDefined();
    expect(screen.queryByText('Beta Workspace')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(screen.getByText('Beta Workspace')).toBeDefined();
  });

  it('lists a successfully opened project in Recent for the signed-in account', async () => {
    sessionStorage.clear();
    const onOpen = vi.fn();
    await act(async () => {
      renderWithProviders(
        <ProjectsPage initialProjects={initialProjects} onOpenWorkspace={onOpen} />
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open workspace for Beta Workspace' }));
    expect(onOpen).toHaveBeenCalledWith('proj-2', 'ws-2');
    fireEvent.click(screen.getByRole('button', { name: 'Recent' }));
    expect(screen.getByText('Beta Workspace')).toBeDefined();
    expect(screen.queryByText('Alpha Project')).toBeNull();
    sessionStorage.clear();
  });

  it('opens the join dialog from the dashboard quick action', async () => {
    await act(async () => {
      renderWithProviders(<ProjectsPage initialProjects={initialProjects} />);
    });
    fireEvent.click(
      screen.getByRole('button', { name: /Join a Project Enter a collaboration code/i })
    );
    expect(screen.getByLabelText(/Collaboration Code/i)).toBeDefined();
  });

  it('shows an authoritative empty result when the project service returns no memberships', async () => {
    const originalFetch = global.fetch;
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ projects: [] }) });
    try {
      await act(async () => {
        renderWithProviders(<ProjectsPage />);
      });
      expect(screen.getByText('No projects yet')).toBeDefined();
      expect(screen.queryByText('Co-Vibe Playground')).toBeNull();
    } finally {
      global.fetch = originalFetch;
      localStorage.removeItem('co_vibe_projects_cache');
    }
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

  it('keeps the form and never opens a fabricated project when creation is denied', async () => {
    const request = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ message: 'Permission denied' }), { status: 403 })
      );
    const open = vi.fn();
    try {
      await act(async () => {
        renderWithProviders(<ProjectsPage initialProjects={[]} onOpenWorkspace={open} />);
      });
      fireEvent.click(screen.getByTestId('create-project-btn'));
      fireEvent.change(screen.getByLabelText(/Project Name/i), {
        target: { value: 'New Gamma Project' },
      });
      fireEvent.click(screen.getByTestId('create-project-submit-btn'));
      await screen.findByText('Permission denied');
      expect((screen.getByLabelText(/Project Name/i) as HTMLInputElement).value).toBe(
        'New Gamma Project'
      );
      expect(screen.queryByTestId(/^project-card-/)).toBeNull();
      expect(open).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });

  it('retries workspace lookup after a confirmed creation without creating a second project', async () => {
    const id = '94da9608-34a1-4eca-badd-101f20018310';
    const workspace = '119e69c8-8d99-4073-84ac-49a067ade171';
    const request = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        Response.json({ project: { id, name: 'Recovery' }, member: { role: 'owner' } })
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ workspaces: [{ id: workspace }] }));
    const open = vi.fn();
    try {
      await act(async () => {
        renderWithProviders(<ProjectsPage initialProjects={[]} onOpenWorkspace={open} />);
      });
      fireEvent.click(screen.getByTestId('create-project-btn'));
      fireEvent.change(screen.getByLabelText(/Project Name/i), { target: { value: 'Recovery' } });
      fireEvent.click(screen.getByTestId('create-project-submit-btn'));
      fireEvent.click(await screen.findByRole('button', { name: 'Retry opening workspace' }));
      await waitFor(() => expect(open).toHaveBeenCalledWith(id, workspace));
      expect(request.mock.calls.filter(([url]) => url === '/api/v1/projects')).toHaveLength(1);
    } finally {
      request.mockRestore();
    }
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
          id: '94da9608-34a1-4eca-badd-101f20018311',
          activeWorkspaceId: '119e69c8-8d99-4073-84ac-49a067ade172',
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
        fireEvent.change(screen.getByLabelText(/Repository URL/i), {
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
      await act(async () => {
        renderWithProviders(<ProjectsPage initialProjects={[project]} onOpenWorkspace={open} />);
      });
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

  it.each([
    ['opens the older workspace of two', 200, true],
    ['waits for a retry when it cannot know which one is older', 503, false],
  ] as const)(
    'two people open a new project at the same time: %s (BUG-049)',
    async (_case, status, opens) => {
      const id = '896b77e1-712c-4844-af4e-2d7f518a81cc';
      const theirs = '11111111-2222-4333-8444-555555555555';
      const mine = '22222222-2222-4333-8444-555555555555';
      const open = vi.fn();
      let created = false;
      let body: unknown;
      const request = vi.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
        if (init?.method === 'POST') {
          created = true;
          body = JSON.parse(String(init.body));
          return Response.json({ workspace: { id: mine } }, { status: 201 });
        }
        // The other person's workspace is saved after the first list, and before this one's.
        return created
          ? Response.json({ workspaces: [{ id: theirs }, { id: mine }] }, { status })
          : Response.json({ workspaces: [] });
      });
      try {
        await act(async () => {
          renderWithProviders(
            <ProjectsPage
              initialProjects={[
                { id, name: 'New project', createdAt: '2026-12-25', role: 'editor' as const },
              ]}
              onOpenWorkspace={open}
            />
          );
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Open workspace for New project' }));
        });
        expect(created).toBe(true);
        // Without this, a request that arrives late adds a second workspace.
        expect(body).toMatchObject({ onlyIfNone: true });
        if (opens) expect(open.mock.calls[0]?.slice(0, 2)).toEqual([id, theirs]);
        else expect(open).not.toHaveBeenCalled();
      } finally {
        request.mockRestore();
      }
    }
  );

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

  it.each([
    [
      'invalid code',
      () =>
        Promise.resolve(
          Response.json({ message: 'Invalid or expired collaboration code' }, { status: 404 })
        ),
      /invalid or expired/i,
    ],
    [
      'already joined',
      () => Promise.resolve(Response.json({}, { status: 409 })),
      /already a member/i,
    ],
    [
      'service failure',
      () => Promise.resolve(Response.json({ message: 'Service unavailable' }, { status: 503 })),
      /service unavailable/i,
    ],
    [
      'network failure',
      () => Promise.reject(new TypeError('Failed to fetch')),
      /check your connection/i,
    ],
    [
      'unconfirmed membership',
      () =>
        Promise.resolve(
          Response.json({
            project: { id: '23ba03bc-5861-4a86-8656-c4dc54834a68', name: 'Other project' },
            member: {
              id: '705f4daa-4b6d-49ec-8205-91f53bea074f',
              userId: '17a6dae7-61ea-40db-a32c-b1f44fed2434',
              projectId: 'cc981fed-eac3-4c02-970a-cffb9b703b38',
              role: 'editor',
            },
          })
        ),
      /did not confirm/i,
    ],
  ] as const)(
    'keeps the dialog and dashboard intact after %s',
    async (_label, response, message) => {
      const request = vi.spyOn(global, 'fetch').mockImplementation(response);
      const navigate = vi.fn();
      try {
        await act(async () => {
          renderWithProviders(<ProjectsPage initialProjects={[]} onOpenWorkspace={navigate} />);
        });
        fireEvent.click(screen.getByTestId('join-project-btn'));
        const input = screen.getByLabelText(/Collaboration Code/) as HTMLInputElement;
        fireEvent.change(input, { target: { value: ' code ' } });
        fireEvent.click(screen.getByTestId('join-project-submit-btn'));
        await screen.findByText(message);
        expect(input.value).toBe(' code ');
        expect(screen.getByRole('dialog')).toBeDefined();
        expect(request).toHaveBeenCalledWith(
          '/api/v1/projects/join',
          expect.objectContaining({
            method: 'POST',
            body: '{"joinCode":"code"}',
            headers: expect.objectContaining({ Authorization: 'Bearer fake-jwt-token' }),
          })
        );
        expect(screen.queryByTestId(/^project-card-/)).toBeNull();
        expect(navigate).not.toHaveBeenCalled();
      } finally {
        request.mockRestore();
      }
    }
  );
  it('retries the confirmed membership’s workspace without another join or default-workspace creation', async () => {
    const projectId = '23ba03bc-5861-4a86-8656-c4dc54834a68',
      workspaceId = 'cc981fed-eac3-4c02-970a-cffb9b703b38';
    const request = vi
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        Response.json(
          {
            project: { id: projectId, name: 'Research', createdAt: '2026-12-18' },
            member: {
              id: '705f4daa-4b6d-49ec-8205-91f53bea074f',
              projectId,
              userId: '17a6dae7-61ea-40db-a32c-b1f44fed2434',
              role: 'editor',
            },
          },
          { status: 201 }
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ workspaces: [{ id: workspaceId, projectId }] }));
    const navigate = vi.fn();
    try {
      await act(async () => {
        renderWithProviders(<ProjectsPage initialProjects={[]} onOpenWorkspace={navigate} />);
      });
      fireEvent.click(screen.getByTestId('join-project-btn'));
      fireEvent.change(screen.getByLabelText(/Collaboration Code/), { target: { value: 'JOIN' } });
      fireEvent.click(screen.getByTestId('join-project-submit-btn'));
      const retry = await screen.findByRole('button', { name: 'Retry opening workspace' });
      expect(navigate).not.toHaveBeenCalled();
      fireEvent.click(retry);
      await waitFor(() => expect(navigate).toHaveBeenCalledWith(projectId, workspaceId));
      expect(request.mock.calls.map(([url, options]) => [url, options?.method ?? 'GET'])).toEqual([
        ['/api/v1/projects/join', 'POST'],
        [`/api/v1/projects/${projectId}/workspaces`, 'GET'],
        [`/api/v1/projects/${projectId}/workspaces`, 'GET'],
      ]);
    } finally {
      request.mockRestore();
    }
  });
  it('resolves existing workspace UUID on join and strips stale ws- IDs from the authenticated session cache', async () => {
    const projectUuid = '896b77e1-712c-4844-af4e-2d7f518a81cc';
    const workspaceUuid = '22222222-3333-4444-8555-666666666666';
    const handleOpenWorkspace = vi.fn();
    const originalFetch = global.fetch;

    sessionStorage.setItem(
      projectCacheKey('test-user-123'),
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
            member: {
              id: '517aaf30-2a7f-40e4-9aac-b3077465dc7b',
              userId: 'bb25dbc0-4138-4070-bfbd-d8f01fe4802b',
              projectId: projectUuid,
              role: 'editor',
            },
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
        sessionStorage.getItem(projectCacheKey('test-user-123')) || '[]'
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
      sessionStorage.removeItem(projectCacheKey('test-user-123'));
      global.fetch = originalFetch;
    }
  });
});
