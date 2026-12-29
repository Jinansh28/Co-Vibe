// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import * as monaco from 'monaco-editor';
import { afterEach, expect, it, vi } from 'vitest';
import type { Doc } from 'yjs';
import { useEditorStore } from '../editor/useEditorStore.js';
import { useCollaboration } from './useCollaboration.js';
import type { AccessState } from './useWorkspaceAccess.js';

const rooms = vi.hoisted(() => [] as Array<{ doc: Doc; sync: () => void }>);

vi.mock('y-websocket', () => ({
  WebsocketProvider: class {
    awareness = {
      getStates: () => new Map(),
      getLocalState: () => null,
      setLocalStateField() {},
      on() {},
      off() {},
    };
    params = {};
    messageHandlers = [];
    connect() {}
    disconnect() {}
    destroy() {}
    constructor(_url: string, _room: string, doc: Doc) {
      const listeners: Array<(synced: boolean) => void> = [];
      this.on = (event, listener) => event === 'sync' && listeners.push(listener);
      rooms.push({ doc, sync: () => listeners.forEach((listener) => listener(true)) });
    }
    on: (event: string, listener: (synced: boolean) => void) => unknown;
  },
}));
vi.mock('../auth/useAuth.js', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));
// The setup of the other tests replaces the binding with an empty one. This needs the real one.
vi.mock(
  '@co-vibe/collaboration',
  () => import('../../../../../packages/collaboration/src/index.js')
);

afterEach(() => vi.restoreAllMocks());

it('shows shared edits after a reload, not the older file on disk (BUG-005, BUG-010)', async () => {
  const path = 'src/reload.ts';
  const model = monaco.editor.createModel('', 'typescript', monaco.Uri.parse(path));
  const nothing = () => ({ dispose() {} });
  const editor = {
    getModel: () => model,
    getSelection: () => null,
    onDidChangeCursorSelection: nothing,
    createDecorationsCollection: () => ({ set() {}, clear() {} }),
  } as unknown as monaco.editor.IStandaloneCodeEditor;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ ok: true, content: 'older file on disk' })
  );
  useEditorStore.setState({ files: {}, openFiles: [path], activeFilePath: path });
  const user = { name: 'Dev', color: 'blue' };
  const view = renderHook(() =>
    useCollaboration('workspace', path, editor, user, undefined, model)
  );
  await waitFor(() => expect(model.getValue()).toBe('older file on disk'));
  const [{ doc, sync }] = rooms;
  // Before the first sync, nobody can know whether the room already has this file.
  expect(doc.share.has(path)).toBe(false);

  const shared = doc.getText(path);
  shared.insert(0, 'edit that was never saved');
  act(sync);
  await waitFor(() => expect(model.getValue()).toBe('edit that was never saved'));
  expect(shared.toString()).toBe('edit that was never saved');
  expect(useEditorStore.getState().files[path]).toMatchObject({
    dirty: true,
    savedContent: 'older file on disk',
  });

  // From now on, both directions are connected.
  act(() => shared.insert(0, 'their '));
  expect(model.getValue()).toBe('their edit that was never saved');
  act(() => model.setValue('my edit'));
  expect(shared.toString()).toBe('my edit');
  view.unmount();
  model.dispose();
});

it('opens and edits a shared file that is not on this computer, without a runtime (BUG-050)', async () => {
  const path = 'src/theirs.ts';
  const model = monaco.editor.createModel('', 'typescript', monaco.Uri.parse(path));
  const nothing = () => ({ dispose() {} });
  const editor = {
    getModel: () => model,
    getSelection: () => null,
    onDidChangeCursorSelection: nothing,
    createDecorationsCollection: () => ({ set() {}, clear() {} }),
  } as unknown as monaco.editor.IStandaloneCodeEditor;
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
  useEditorStore.setState({ files: {}, openFiles: [path], activeFilePath: path });
  const user = { name: 'Dev', color: 'blue' };
  const snapshots = vi.fn();
  const first = rooms.length;
  const view = renderHook(() =>
    useCollaboration('workspace', path, editor, user, snapshots, model)
  );
  const { doc, sync } = rooms[first];
  const shared = doc.getText(path);
  shared.insert(0, 'their text');
  act(sync);
  await waitFor(() => expect(model.getValue()).toBe('their text'));
  act(() => model.setValue('my edit'));
  expect(shared.toString()).toBe('my edit');
  // This connection never reports its status, so the list comes with the next edit.
  expect(snapshots.mock.lastCall![0].sharedFiles).toEqual([path]);
  // It was never saved on this computer, and the editor says so.
  expect(useEditorStore.getState().files[path]).toMatchObject({ state: 'ready', dirty: true });
  view.unmount();
  model.dispose();
});

it('says why a file is not shown: no access, access not checked, or not shared (BUG-100)', async () => {
  const path = 'src/closed.ts';
  const model = monaco.editor.createModel('', 'typescript', monaco.Uri.parse(path));
  const nothing = () => ({ dispose() {} });
  const editor = {
    getModel: () => model,
    getSelection: () => null,
    onDidChangeCursorSelection: nothing,
    createDecorationsCollection: () => ({ set() {}, clear() {} }),
  } as unknown as monaco.editor.IStandaloneCodeEditor;
  useEditorStore.setState({ files: {}, openFiles: [path], activeFilePath: path });
  const user = { name: 'Dev', color: 'blue' };
  const shownError = () => useEditorStore.getState().files[path]?.error;
  // A viewer keeps the room. The two others lose it.
  const view = renderHook(
    ({ accessState }: { accessState: AccessState }) =>
      useCollaboration('workspace', path, editor, user, undefined, model, 0, {
        readOnly: true,
        roomAllowed: accessState === 'verified',
        accessState,
      }),
    { initialProps: { accessState: 'verified' as AccessState } }
  );
  await waitFor(() => expect(shownError()).toMatch(/not currently shared/));
  view.rerender({ accessState: 'denied' });
  await waitFor(() =>
    expect(shownError()).toBe('You do not have access to this project any more.')
  );
  view.rerender({ accessState: 'unavailable' });
  await waitFor(() => expect(shownError()).toMatch(/could not be checked/));
  view.unmount();
  model.dispose();
});
