// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useWorkspaceAccess } from './useWorkspaceAccess.js';
afterEach(() => vi.restoreAllMocks());
describe('workspace authorization presentation', () => {
  it('verifies the role and workspace using the authenticated project API', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        project: { id: 'project' },
        role: 'viewer',
        workspaces: [{ id: 'workspace' }],
      })
    );
    const { result } = renderHook(() =>
      useWorkspaceAccess('project', 'workspace', 'token', 'account')
    );
    expect(result.current.readOnly).toBe(true);
    expect(result.current.roomAllowed).toBe(false);
    await waitFor(() => expect(result.current.role).toBe('viewer'));
    expect(result.current.roomAllowed).toBe(true);
    expect(result.current.readOnly).toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/projects/project'),
      expect.objectContaining({ headers: { Authorization: 'Bearer token' } })
    );
  });
  it('refuses a stale project or an unauthorized workspace, and retries a transient error', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(
        Response.json({ project: { id: 'project' }, role: 'editor', workspaces: [{ id: 'other' }] })
      )
      .mockResolvedValueOnce(
        Response.json({
          project: { id: 'project' },
          role: 'editor',
          workspaces: [{ id: 'workspace' }],
        })
      );
    const { result, rerender } = renderHook(
      ({ account }) => useWorkspaceAccess('project', 'workspace', 'token', account),
      { initialProps: { account: 'ada' } }
    );
    await waitFor(() => expect(result.current.state).toBe('unavailable'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.state).toBe('denied'));
    expect(result.current.roomAllowed).toBe(false);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.role).toBe('editor'));
    expect(result.current.readOnly).toBe(false);
    fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
    rerender({ account: 'grace' });
    expect(result.current.roomAllowed).toBe(false);
    await waitFor(() => expect(result.current.state).toBe('denied'));
  });
});
