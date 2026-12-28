// @vitest-environment jsdom
import { afterEach, beforeAll, describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import React from 'react';
import App from './App.js';

// Its web workers do not exist in this environment.
vi.mock('./monacoWorker.js', () => ({}));

vi.mock('./lib/supabaseClient.js', () => {
  return {
    supabase: {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: {
            session: {
              access_token: 'test-token',
              user: { id: 'user-1', email: 'test@example.com' },
            },
          },
          error: null,
        }),
        onAuthStateChange: vi.fn().mockReturnValue({
          data: { subscription: { unsubscribe: vi.fn() } },
        }),
        signInWithPassword: vi.fn(),
        signUp: vi.fn(),
        signOut: vi.fn(),
      },
    },
  };
});

describe('Web App Shell UI', () => {
  // This environment translates the whole editor first, which says nothing about a browser.
  beforeAll(() => import('./components/layout/WorkspaceView.js'), 120_000);
  afterEach(() => vi.restoreAllMocks());
  it('renders Projects Dashboard when authenticated and transitions to IDE shell on workspace open', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
      if (url === '/api/v1/projects' && init?.method === 'POST')
        return Response.json(
          {
            project: {
              id: '94da9608-34a1-4eca-badd-101f20018311',
              name: 'Test Workspace Project',
              activeWorkspaceId: '119e69c8-8d99-4073-84ac-49a067ade172',
            },
            member: { role: 'owner' },
          },
          { status: 201 }
        );
      if (url === '/api/v1/projects') return Response.json({ projects: [] });
      return new Response(null, { status: 503 });
    });
    await act(async () => {
      render(<App />);
    });

    await waitFor(() => {
      expect(screen.getAllByText(/Co-Vibe/i).length).toBeGreaterThan(0);
      expect(screen.getByTestId('projects-page')).toBeDefined();
    });

    // Create a project to enter workspace view
    const createBtn = screen.getByTestId('create-project-btn');
    await act(async () => {
      fireEvent.click(createBtn);
    });

    const nameInput = screen.getByLabelText(/Project Name/i);
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'Test Workspace Project' } });
    });

    const submitBtn = screen.getByTestId('create-project-submit-btn');
    await act(async () => {
      fireEvent.click(submitBtn);
    });

    expect(
      await screen.findByRole('button', { name: /Run Project/i }, { timeout: 5_000 })
    ).toBeDefined();
  }, 30_000);
});
