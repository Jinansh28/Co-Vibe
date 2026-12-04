// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { TopBar } from './TopBar.js';
import { clearRuntimeGrants } from '../../lib/runtimeConfig.js';

describe('TopBar Live Runtime Health & Workspace Status', () => {
  beforeEach(() => {
    clearRuntimeGrants();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const baseProps = {
    isSidebarOpen: true,
    onToggleSidebar: vi.fn(),
    isTerminalOpen: false,
    onToggleTerminal: vi.fn(),
    isAgentOpen: false,
    onToggleAgent: vi.fn(),
  };

  it('displays Runtime Paired when runtime /health and /api/v1/pairing/status report paired', async () => {
    vi.spyOn(global, 'fetch').mockImplementation((url: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/health')) {
        return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
      }
      if (urlStr.endsWith('/api/v1/pairing/status')) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, paired: true }), { status: 200 })
        );
      }
      return Promise.reject(new Error('Unexpected fetch'));
    });

    render(<TopBar {...baseProps} workspaceName="Alpha App" branchName="feat/auth" />);

    await waitFor(() => {
      const badge = screen.getByTestId('runtime-status-badge');
      expect(badge.getAttribute('data-status')).toBe('paired');
      expect(badge.textContent).toContain('Runtime Paired');
    });

    expect(screen.getByTestId('topbar-workspace-name').textContent).toBe('Alpha App');
    expect(screen.getByTestId('topbar-branch-name').textContent).toBe('feat/auth');
  });

  it('displays Runtime Unpaired when runtime is healthy but unpaired, and pairs on click', async () => {
    let approve!: (response: Response) => void;
    const expiresAt = Date.now() + 60_000;
    vi.spyOn(global, 'fetch').mockImplementation((url: any) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/health')) {
        return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
      }
      if (urlStr.endsWith('/api/v1/pairing/status')) {
        return Promise.resolve(
          Response.json({ paired: false, runtimeId: 'rt-1', publicKey: 'A'.repeat(87) })
        );
      }
      if (urlStr.endsWith('/api/v1/workspaces/ws-1/runtime/pairing')) {
        return Promise.resolve(
          Response.json({
            code: '123456',
            expiresAt,
            workspaceId: 'ws-1',
            challengeId: '018d82aa-a302-7040-93ab-85393eff5e5c',
          })
        );
      }
      if (urlStr.endsWith('/api/v1/pairing/verify')) {
        return new Promise<Response>((resolve) => {
          approve = resolve;
        });
      }
      return Promise.reject(new Error('Unexpected fetch'));
    });

    render(<TopBar {...baseProps} workspaceId="ws-1" accessToken="editor-token" />);

    const badge = await screen.findByTestId('runtime-status-badge');
    await waitFor(() => {
      expect(badge.getAttribute('data-status')).toBe('unpaired');
      expect(badge.textContent).toContain('Runtime Unpaired');
    });

    fireEvent.click(badge);
    expect((await screen.findByRole('status')).textContent).toContain(
      'Enter 123456 in the runtime terminal.'
    );
    expect(badge.getAttribute('data-status')).toBe('unpaired');
    approve(Response.json({ ok: true, token: 'local-grant', runtimeId: 'rt-1', expiresAt }));

    await waitFor(() => {
      expect(badge.getAttribute('data-status')).toBe('paired');
      expect(badge.textContent).toContain('Runtime Paired');
    });
  });

  it('displays Runtime Offline when /health fails or rejects', async () => {
    vi.spyOn(global, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));

    render(<TopBar {...baseProps} />);

    await waitFor(() => {
      const badge = screen.getByTestId('runtime-status-badge');
      expect(badge.getAttribute('data-status')).toBe('offline');
      expect(badge.textContent).toContain('Runtime Offline');
    });
  });
});
