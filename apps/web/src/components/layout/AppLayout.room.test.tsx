// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React, { useEffect } from 'react';
import { NotificationProvider } from '../../context/NotificationContext.js';
import {
  emptyCollaboration,
  type CollaborationSnapshot,
} from '../../features/collaboration/presence.js';
import { AppLayout } from './AppLayout.js';

const editor = vi.hoisted(() => ({
  mounts: 0,
  props: {} as {
    workspaceId?: string;
    readOnly?: boolean;
    roomAllowed?: boolean;
    accessState?: string;
    onPresence?: (snapshot: unknown) => void;
  },
}));
vi.mock('./EditorPane.js', () => ({
  EditorPane: (props: typeof editor.props) => {
    editor.props = props;
    useEffect(() => void editor.mounts++, []);
    return null;
  },
}));
vi.mock('../../features/auth/useAuth.js', () => ({
  useAuth: () => ({
    user: { id: 'user-1', email: 'dev@example.com' },
    session: { access_token: 'fixture-token' },
  }),
}));

const id = 'abcdef01-1111-4111-8111-abcdefabcdef';
const shell = (workspaceId: string) => (
  <NotificationProvider>
    <AppLayout workspaceId={workspaceId} />
  </NotificationProvider>
);

describe('workspace room in the IDE shell', () => {
  beforeEach(() => {
    localStorage.clear();
    editor.mounts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ ok: true, files: [], tasks: [] }))
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('uses the canonical workspace ID and does not remount for another spelling', () => {
    const view = render(shell(id.toUpperCase()));
    expect(editor.props.workspaceId).toBe(id);
    view.rerender(shell(id));
    expect(editor.mounts).toBe(1);
    // Malformed IDs are passed on unchanged, for the server to reject.
    view.rerender(shell(id.toUpperCase() + '0'));
    expect(editor.props.workspaceId).toBe(id.toUpperCase() + '0');
  });

  it.each([
    ['viewer', { readOnly: true, roomAllowed: true, accessState: 'verified' }],
    [undefined, { readOnly: true, roomAllowed: false, accessState: 'denied' }],
  ])('reads the role again when the room denies access (now %s)', async (next, expected) => {
    const projectId = '22222222-2222-4222-8222-222222222222';
    let role: string | undefined = 'editor';
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (!String(input).endsWith('/projects/' + projectId))
          return Response.json({ ok: true, files: [], tasks: [] });
        reads++;
        return role
          ? Response.json({ project: { id: projectId }, workspaces: [{ id }], role })
          : Response.json({ error: 'Forbidden' }, { status: 403 });
      })
    );
    render(
      <NotificationProvider>
        <AppLayout projectId={projectId} workspaceId={id} />
      </NotificationProvider>
    );
    await waitFor(() => expect(editor.props).toMatchObject({ readOnly: false, roomAllowed: true }));
    const before = reads;
    role = next;
    act(() =>
      editor.props.onPresence!({ ...emptyCollaboration, state: 'failed', accessDenied: true })
    );
    await waitFor(() => expect(editor.props).toMatchObject(expected));
    expect(reads).toBe(before + 1);
    // Only a person without access is told so. A viewer keeps the project.
    expect(screen.queryAllByText(/do not have access to this project any more/)).toHaveLength(
      next ? 0 : 1
    );
  });

  it('lists the files of other people for an editor, also in the file search (BUG-050)', async () => {
    render(shell(id));
    expect(editor.props.readOnly).toBe(false);
    act(() =>
      editor.props.onPresence!({
        ...emptyCollaboration,
        state: 'connected',
        sharedFiles: ['theirs.ts'],
      })
    );
    const shared = await screen.findByRole('group', { name: 'Shared, not on this computer' });
    expect(within(shared).getByText('theirs.ts')).toBeDefined();
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
    const search = await screen.findByRole('dialog');
    await waitFor(() => expect(search.textContent).toContain('theirs.ts'));
  });

  it('keeps one warning on screen until the room saves again', () => {
    render(shell(id));
    const publish = (next: Partial<CollaborationSnapshot>) =>
      act(() => editor.props.onPresence!({ ...emptyCollaboration, ...next }));
    const warning = () => screen.queryAllByText(/shared edits are not saved on the server/i);

    expect(warning()).toHaveLength(0);
    publish({ saveFailed: true });
    publish({ saveFailed: true, sharedFiles: ['a.ts'] });
    expect(warning()).toHaveLength(1);
    publish({});
    expect(warning()).toHaveLength(0);
  });

  it('warns before the daily limit, and says that this browser keeps a copy after it', () => {
    render(shell(id));
    const publish = (next: Partial<CollaborationSnapshot>) =>
      act(() => editor.props.onPresence!({ ...emptyCollaboration, ...next }));
    publish({ saveLimit: 'near' });
    expect(screen.getByText(/can soon no longer be saved today/i)).toBeTruthy();
    publish({ saveFailed: true, saveLimit: 'reached', copyKept: true });
    expect(screen.queryByText(/can soon no longer be saved today/i)).toBeNull();
    expect(screen.getByText(/limit of the project owner is reached.*keeps a copy/i)).toBeTruthy();
    publish({ saveFailed: true, saveLimit: 'reached' });
    expect(screen.getByText(/limit.*reached.*save your files/i)).toBeTruthy();
  });
});
