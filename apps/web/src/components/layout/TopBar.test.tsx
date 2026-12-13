// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { TopBar } from './TopBar.js';
import { clearRuntimeGrants, fetchRuntime } from '../../lib/runtimeConfig.js';
import {
  useRuntimeConnection,
  connectionLabels,
} from '../../features/runtime/useRuntimeConnection.js';
import {
  RuntimeConnectionDialog,
  RUNTIME_START_COMMAND,
} from '../../features/runtime/RuntimeConnectionDialog.js';

const identity = { runtimeId: 'rt-1', publicKey: 'A'.repeat(87) };
const challengeId = '018d82aa-a302-7040-93ab-85393eff5e5c';
const baseProps = {
  isSidebarOpen: true,
  onToggleSidebar: vi.fn(),
  isTerminalOpen: false,
  onToggleTerminal: vi.fn(),
  isAgentOpen: false,
  onToggleAgent: vi.fn(),
};

function Harness({
  workspaceId = 'ws-1',
  userId = 'user-1',
  poll = 15000,
}: {
  workspaceId?: string;
  userId?: string;
  poll?: number;
}) {
  const runtime = useRuntimeConnection(workspaceId, 'editor-token', userId, poll);
  return (
    <>
      <TopBar {...baseProps} runtime={runtime} workspaceName="Alpha App" branchName="feat/auth" />
      <span data-testid="footer-runtime">{connectionLabels[runtime.state]}</span>
      {runtime.opened && <RuntimeConnectionDialog runtime={runtime} workspaceName="Alpha App" />}
    </>
  );
}
function setup() {
  let available = true,
    paired = false,
    deny = false,
    expired = false,
    fail = false,
    pairingTtl = 60000;
  let approve: ((response: Response) => void) | undefined;
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.endsWith('/health')) {
      if (!available) throw new TypeError('Failed to fetch');
      return Response.json({ service: 'local-runtime', status: 'ok', version: '0.1.0' });
    }
    if (path.endsWith('/api/v1/pairing/status'))
      return Response.json({
        ...identity,
        paired: paired && new Headers(init?.headers).get('Authorization') === 'Bearer local-grant',
      });
    if (path.endsWith('/runtime/pairing')) {
      if (fail) throw new TypeError('Failed to fetch');
      if (deny) return Response.json({ error: 'denied' }, { status: 403 });
      const workspaceId = path.split('/').at(-3)!;
      return Response.json({
        workspaceId,
        challengeId,
        code: '123456',
        expiresAt: expired ? Date.now() - 1 : Date.now() + pairingTtl,
      });
    }
    if (path.endsWith('/api/v1/pairing/verify')) {
      return new Promise<Response>((resolve, reject) => {
        approve = resolve;
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    }
    return Response.json({ ok: true });
  });
  return {
    mock,
    setAvailable: (value: boolean) => {
      available = value;
    },
    deny: () => {
      deny = true;
    },
    expire: () => {
      expired = true;
    },
    fail: () => {
      fail = true;
    },
    expiresSoon: (ms: number) => {
      pairingTtl = ms;
    },
    confirm: (valid = true) => {
      paired = valid;
      approve?.(
        valid
          ? Response.json({
              ok: true,
              token: 'local-grant',
              runtimeId: identity.runtimeId,
              expiresAt: Date.now() + 60000,
            })
          : Response.json({ ok: false }, { status: 401 })
      );
    },
  };
}
const badge = () => screen.getByTestId('runtime-status-badge');
async function state(value: string) {
  await waitFor(() => expect(badge().getAttribute('data-connection-state')).toBe(value));
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
async function begin() {
  fireEvent.click(badge());
  click('Connect Runtime');
  await screen.findByTestId('runtime-pairing-code');
}

describe('Runtime connection workspace interface', () => {
  beforeEach(() => {
    clearRuntimeGrants();
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('shows startup instructions when the runtime is unavailable, and retries when it comes online', async () => {
    const service = setup();
    service.setAvailable(false);
    render(<Harness />);
    await state('disconnected');
    fireEvent.click(badge());
    expect(screen.getByText(RUNTIME_START_COMMAND)).toBeDefined();
    click('Connect Runtime');
    await state('error');
    expect(screen.getByRole('alert').textContent).toContain('daemon');
    service.setAvailable(true);
    click('Try again');
    await screen.findByTestId('runtime-pairing-code');
    expect(screen.getByTestId('topbar-workspace-name').textContent).toBe('Alpha App');
    expect(screen.getByTestId('topbar-branch-name').textContent).toBe('feat/auth');
  });
  it('copies the terminal command and code, waits for a confirmed grant, and closing the dialog preserves it', async () => {
    const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const service = setup();
    render(<Harness />);
    await state('disconnected');
    await begin();
    expect(screen.getByTestId('runtime-pairing-code').textContent).toBe('123456');
    expect(screen.getByTestId('runtime-code-expiry').textContent).toMatch(/^\d+:\d{2}$/);
    expect(screen.getByTestId('footer-runtime').textContent).toBe('Pairing');
    click('Copy terminal command');
    click('Copy pairing code');
    expect(clipboard).toHaveBeenCalledWith(RUNTIME_START_COMMAND);
    expect(clipboard).toHaveBeenCalledWith('123456');
    click('Close');
    expect(screen.queryByTestId('runtime-connection-dialog')).toBeNull();
    fireEvent.click(badge());
    expect(screen.getByTestId('runtime-pairing-code').textContent).toBe('123456');
    expect(
      service.mock.mock.calls.filter(([url]) => String(url).endsWith('/runtime/pairing'))
    ).toHaveLength(1);
    await act(async () => service.confirm());
    await state('connected');
    expect(screen.getByTestId('footer-runtime').textContent).toBe('Connected');
    expect(screen.getByText('0.1.0')).toBeDefined();
    expect(screen.queryByTestId('runtime-pairing-code')).toBeNull();
    click('Close');
    await fetchRuntime('/api/v1/files', {}, 'ws-1');
    expect(new Headers(service.mock.mock.calls.at(-1)?.[1]?.headers).get('Authorization')).toBe(
      'Bearer local-grant'
    );
    fireEvent.click(badge());
    click('Disconnect');
    await state('disconnected');
    await fetchRuntime('/api/v1/files', {}, 'ws-1');
    expect(
      new Headers(service.mock.mock.calls.at(-1)?.[1]?.headers).get('Authorization')
    ).toBeNull();
  });
  it('cancels approval and rejects invalid daemon approval without success', async () => {
    const service = setup();
    render(<Harness />);
    await begin();
    click('Cancel pairing');
    await state('disconnected');
    expect(screen.queryByTestId('runtime-pairing-code')).toBeNull();
    await act(async () => {});
    click('Connect Runtime');
    await screen.findByTestId('runtime-pairing-code');
    await act(async () => service.confirm(false));
    await state('error');
    expect(screen.getByRole('alert').textContent).toContain('declined, invalid or expired');
  });
  it.each([
    ['expired', 'expired'],
    ['permissions', 'write access'],
    ['network', 'network'],
  ] as const)('reports %s during pairing', async (kind, message) => {
    const service = setup();
    if (kind === 'expired') service.expire();
    else if (kind === 'permissions') service.deny();
    else service.fail();
    render(<Harness />);
    fireEvent.click(badge());
    click('Connect Runtime');
    await state('error');
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(screen.queryByTestId('runtime-pairing-code')).toBeNull();
  });
  it('expires a pending pairing code and allows a new request', async () => {
    const service = setup();
    service.expiresSoon(1500);
    render(<Harness />);
    await begin();
    await waitFor(() => expect(badge().getAttribute('data-connection-state')).toBe('error'), {
      timeout: 3500,
    });
    expect(screen.getByRole('alert').textContent).toContain('expired');
    expect(screen.queryByTestId('runtime-pairing-code')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });
  it('reports a lost connection and recovers an existing grant without issuing a duplicate challenge', async () => {
    const service = setup();
    render(<Harness poll={50} />);
    await begin();
    await act(async () => service.confirm());
    await state('connected');
    service.setAvailable(false);
    await state('lost');
    expect(screen.getByTestId('footer-runtime').textContent).toBe('Connection lost');
    service.setAvailable(true);
    await state('connected');
    expect(
      service.mock.mock.calls.filter(([url]) => String(url).endsWith('/runtime/pairing'))
    ).toHaveLength(1);
  });
  it('discards the code when the workspace or authenticated user changes', async () => {
    const service = setup();
    const view = render(<Harness />);
    await begin();
    view.rerender(<Harness workspaceId="ws-2" userId="user-2" />);
    await state('disconnected');
    expect(screen.queryByTestId('runtime-connection-dialog')).toBeNull();
    expect(screen.queryByText('123456')).toBeNull();
    await act(async () => service.confirm());
    await state('disconnected');
  });
});
