// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import App from '../../App.js';
import { projectCacheKey } from './projectCache.js';

const auth = vi.hoisted(() => {
  const listeners = new Set<(event: string, session: unknown) => void>();
  return {
    getSession: vi.fn(),
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    onAuthStateChange: vi.fn((listener: (event: string, session: unknown) => void) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    }),
    emit: (event: string, session: unknown) => {
      for (const listener of listeners) listener(event, session);
    },
  };
});
vi.mock('../../lib/supabaseClient.js', () => ({ supabase: { auth } }));
const userA: User & { email: string } = {
  aud: 'authenticated',
  role: 'authenticated',
  app_metadata: {},
  created_at: '2026-01-01T00:00:00Z',
  id: '11111111-1111-4111-8111-111111111111',
  email: 'alice@example.invalid',
  user_metadata: { full_name: 'Alice' },
};
const userB: User & { email: string } = {
  aud: 'authenticated',
  role: 'authenticated',
  app_metadata: {},
  created_at: '2026-01-01T00:00:00Z',
  id: '22222222-2222-4222-8222-222222222222',
  email: 'bob@example.invalid',
  user_metadata: { full_name: 'Bob' },
};
const sessionA: Session = {
  user: userA,
  access_token: 'fixture-A',
  refresh_token: 'refresh-A',
  expires_in: 3600,
  token_type: 'bearer',
};
const sessionB: Session = {
  user: userB,
  access_token: 'fixture-B',
  refresh_token: 'refresh-B',
  expires_in: 3600,
  token_type: 'bearer',
};
const a = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Alice Private Project',
  description: 'Alice only',
  role: 'owner',
  joinCode: 'ALICE-ONLY-123',
  createdAt: '2026-01-01',
  activeWorkspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab',
};
const b = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  name: 'Bob Private Project',
  description: 'Bob only',
  role: 'owner',
  joinCode: 'BOB-ONLY-456',
  createdAt: '2026-01-01',
};
const keyA = projectCacheKey(userA.id),
  keyB = projectCacheKey(userB.id);
const unavailable = () => new Response(null, { status: 503 });
const list = (...projects: unknown[]) => Response.json({ projects });

describe('BUG-024 authenticated project cache isolation', () => {
  let loadA: () => Promise<Response>;
  let loadB: () => Promise<Response>;
  let request: MockInstance<typeof fetch>;
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    auth.getSession.mockReset().mockResolvedValue({ data: { session: null }, error: null });
    auth.signInWithPassword.mockReset().mockImplementation(async ({ email }) => ({
      data: { session: email === userA.email ? sessionA : sessionB },
      error: null,
    }));
    auth.signOut.mockReset().mockResolvedValue({ error: null });
    loadA = async () => list(a);
    loadB = async () => unavailable();
    request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) !== '/api/v1/projects') return unavailable();
      const token = new Headers(init?.headers).get('Authorization');
      if (token === 'Bearer fixture-A' || token === 'Bearer fixture-A-refresh') return loadA();
      if (token === 'Bearer fixture-B') return loadB();
      return new Response(null, { status: 401 });
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  async function open(session: Session | null = null) {
    auth.getSession.mockResolvedValue({ data: { session }, error: null });
    const view = render(<App />);
    await act(async () => {});
    return view;
  }
  async function login(email: string) {
    fireEvent.change(screen.getByLabelText('Email Address'), { target: { value: email } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), {
      target: { value: 'test-password' },
    });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Sign In$/ })));
    await screen.findByTestId('projects-page');
  }
  async function logout(name: string) {
    fireEvent.click(screen.getByLabelText('Account for ' + name));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sign Out' })));
    await screen.findByRole('button', { name: /^Sign In$/ });
  }
  function assertAliceAbsent() {
    expect(screen.queryByText(a.name)).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Copy collaboration code ' + a.joinCode })
    ).toBeNull();
    expect(document.body.textContent).not.toContain(a.joinCode);
    expect(sessionStorage.getItem(keyA)).toBeNull();
    expect(localStorage.getItem('co_vibe_projects_cache')).toBeNull();
  }
  it('discards unowned legacy data and another account’s scoped storage before a failed list can render', async () => {
    localStorage.setItem('co_vibe_projects_cache', JSON.stringify([a]));
    sessionStorage.setItem(keyA, JSON.stringify([a]));
    sessionStorage.setItem('co-vibe.recent.' + userA.id, JSON.stringify([a.id]));
    localStorage.setItem('unrelated-preference', 'keep');
    sessionStorage.setItem('other-tab-data', 'keep');
    await open(sessionB);
    await screen.findByText('Projects unavailable');
    assertAliceAbsent();
    expect(sessionStorage.getItem('co-vibe.recent.' + userA.id)).toBeNull();
    expect(localStorage.getItem('unrelated-preference')).toBe('keep');
    expect(sessionStorage.getItem('other-tab-data')).toBe('keep');
  });
  it('signs A out, signs B in without a reload, handles B failure and retrieves A again', async () => {
    await open();
    await login(userA.email);
    await screen.findByText(a.name);
    expect(
      screen.getByRole('button', { name: 'Copy collaboration code ' + a.joinCode })
    ).toBeTruthy();
    expect(sessionStorage.getItem(keyA)).toContain(a.joinCode);
    await logout('Alice');
    expect(sessionStorage.getItem(keyA)).toBeNull();
    await login(userB.email);
    await screen.findByText('Projects unavailable');
    assertAliceAbsent();
    await logout('Bob');
    await login(userA.email);
    await screen.findByText(a.name);
    expect(sessionStorage.getItem(keyA)).toContain(a.joinCode);
  });
  it('ignores an old in-flight response when authentication changes directly, including storage writes', async () => {
    await open(sessionA);
    await screen.findByText(a.name);
    let finish!: (response: Response) => void;
    loadA = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    await act(async () =>
      auth.emit('TOKEN_REFRESHED', { ...sessionA, access_token: 'fixture-A-refresh' })
    );
    await screen.findByTestId('projects-loading');
    const oldRequest = request.mock.calls.at(-1)?.[1] as RequestInit;
    await act(async () => auth.emit('SIGNED_IN', sessionB));
    await screen.findByText('Projects unavailable');
    assertAliceAbsent();
    expect(oldRequest.signal?.aborted).toBe(true);
    await act(async () => finish(list(a)));
    assertAliceAbsent();
  });
  it('keeps the correct authenticated account’s cache on reload and transient failure', async () => {
    const view = await open(sessionA);
    await screen.findByText(a.name);
    expect(sessionStorage.getItem(keyA)).toContain(a.joinCode);
    view.unmount();
    loadA = async () => unavailable();
    await open(sessionA);
    await screen.findByText('Couldn’t refresh projects. Showing the local list.');
    expect(screen.getByText(a.name)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Copy collaboration code ' + a.joinCode })
    ).toBeTruthy();
    expect(sessionStorage.getItem(keyB)).toBeNull();
  });
  it.each([200, 403])(
    'invalidates cached cards after an empty list or access denial (%s)',
    async (status) => {
      await open(sessionA);
      await screen.findByText(a.name);
      loadA = async () => (status === 200 ? list() : new Response(null, { status }));
      await act(async () =>
        auth.emit('TOKEN_REFRESHED', { ...sessionA, access_token: 'fixture-A-refresh' })
      );
      await screen.findByText(status === 200 ? 'No projects yet' : 'Projects unavailable');
      expect(screen.queryByText(a.name)).toBeNull();
      expect(sessionStorage.getItem(keyA) ?? '').not.toContain(a.joinCode);
      loadA = async () => unavailable();
      await act(async () =>
        auth.emit('TOKEN_REFRESHED', { ...sessionA, access_token: 'fixture-A' })
      );
      await screen.findByText('Projects unavailable');
      expect(screen.queryByText(a.name)).toBeNull();
    }
  );
  it('allows B’s own successful retry after failure and does not retain codes on non-owner cards', async () => {
    await open(sessionB);
    await screen.findByText('Projects unavailable');
    loadB = async () => list(b, { ...a, id: 'other', name: 'Shared project', role: 'editor' });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Retry$/ })));
    await screen.findByText(b.name);
    expect(sessionStorage.getItem(keyB)).toContain(b.joinCode);
    expect(sessionStorage.getItem(keyB)).not.toContain(a.joinCode);
    expect(
      screen.queryByRole('button', { name: 'Copy collaboration code ' + a.joinCode })
    ).toBeNull();
  });
  it('does not restore a delayed initial session after a newer authenticated identity arrives', async () => {
    let resolveInitial!: (session: unknown) => void;
    auth.getSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitial = resolve;
        })
    );
    render(<App />);
    await act(async () => auth.emit('SIGNED_IN', sessionB));
    await screen.findByText('Projects unavailable');
    await act(async () => resolveInitial({ data: { session: sessionA }, error: null }));
    expect(screen.getByRole('heading', { name: /Welcome back, Bob/ })).toBeTruthy();
    assertAliceAbsent();
  });

  it.each(['create', 'join'] as const)(
    'does not publish or navigate an old-account %s response after switching',
    async (operation) => {
      await open(sessionA);
      await screen.findByText(a.name);
      let resolveRequest!: (response: Response) => void;
      request.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRequest = resolve;
          })
      );
      if (operation === 'create') {
        fireEvent.click(screen.getByTestId('create-project-btn'));
        fireEvent.change(screen.getByLabelText(/Project Name/i), {
          target: { value: 'Old account pending create' },
        });
        fireEvent.click(screen.getByTestId('create-project-submit-btn'));
      } else {
        fireEvent.click(screen.getByTestId('join-project-btn'));
        fireEvent.change(screen.getByRole('textbox', { name: /^Collaboration Code/i }), {
          target: { value: 'JOIN-FIXTURE' },
        });
        fireEvent.click(screen.getByTestId('join-project-submit-btn'));
      }
      await waitFor(() => expect(resolveRequest).toBeDefined());
      await act(async () => auth.emit('SIGNED_IN', sessionB));
      await screen.findByText('Projects unavailable');
      await act(async () =>
        resolveRequest(
          Response.json(
            {
              project: a,
              member: {
                role: 'owner',
                id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
                userId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                projectId: a.id,
              },
            },
            { status: 201 }
          )
        )
      );
      assertAliceAbsent();
      expect(screen.getByTestId('projects-page')).toBeTruthy();
      expect(screen.queryByTestId('app-layout')).toBeNull();
    }
  );
});
