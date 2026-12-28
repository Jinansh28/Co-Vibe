// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, renderHook, act, waitFor } from '@testing-library/react';
import * as monaco from 'monaco-editor';
import type { Doc } from 'yjs';
import { YjsMonacoAdapter } from '@co-vibe/collaboration';
import {
  decodeRoomFill,
  encodeRoomFill,
  ROOM_FILL_MESSAGE,
  type RoomFill,
} from '@co-vibe/protocol';
import { useEditorStore } from '../editor/useEditorStore.js';
import { useCollaboration } from './useCollaboration.js';

const { providerInstances, MockWebsocketProvider, mockAuthState } = vi.hoisted(() => {
  const instances: Array<{
    serverUrl: string;
    roomName: string;
    handlers: Record<string, Array<(arg: any) => void>>;
    disconnect: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    params: { token: string };
    shouldReconnect: (event: { code: number }) => boolean;
    awareness: { on: ReturnType<typeof vi.fn>; getStates: () => Map<number, unknown> };
    doc: Doc;
  }> = [];

  class MockProvider {
    awareness = {
      getStates: () => new Map([[1, { user: { name: 'Ada' } }]]),
      getLocalState: () => ({}),
      setLocalStateField: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    };
    params: { token: string };
    shouldReconnect: (event: { code: number }) => boolean;
    connect = vi.fn();
    destroy = () => this.disconnect();
    handlers: Record<string, Array<(arg: any) => void>> = {};
    disconnect = vi.fn();
    messageHandlers: unknown[] = [() => {}];
    serverUrl: string;
    roomName: string;

    constructor(
      serverUrl: string,
      roomName: string,
      public doc: Doc,
      options: {
        params: { token: string };
        shouldReconnect: (event: { code: number }) => boolean;
      }
    ) {
      this.shouldReconnect = options.shouldReconnect;
      this.params = options.params;
      this.serverUrl = serverUrl;
      this.roomName = roomName;
      instances.push(this);
    }

    on(event: string, cb: (arg: any) => void) {
      this.handlers[event] = this.handlers[event] || [];
      this.handlers[event].push(cb);
    }

    emit(event: string, arg: any) {
      for (const cb of this.handlers[event] || []) {
        cb(arg);
      }
    }
  }

  const authState = {
    accessToken: 'test-jwt-token' as string | undefined,
    expiresAt: undefined as number | undefined,
  };

  return {
    providerInstances: instances,
    MockWebsocketProvider: MockProvider,
    mockAuthState: authState,
  };
});

vi.mock('y-websocket', () => ({
  WebsocketProvider: MockWebsocketProvider,
}));

vi.mock('../auth/useAuth.js', () => ({
  useAuth: () => ({
    session: mockAuthState.accessToken
      ? { access_token: mockAuthState.accessToken, expires_at: mockAuthState.expiresAt }
      : null,
  }),
}));

describe('useCollaboration WebSocket URL routing', () => {
  beforeEach(() => {
    providerInstances.length = 0;
    mockAuthState.accessToken = 'test-jwt-token';
    mockAuthState.expiresAt = undefined;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    cleanup();
    for (const model of monaco.editor.getModels()) model.dispose();
  });

  it('connects to localhost:8787 in local dev when env vars are unset', () => {
    const { result } = renderHook(() =>
      useCollaboration('ws-1', null, null, { name: 'Dev', color: '#38bdf8' })
    );

    expect(providerInstances).toHaveLength(1);
    expect(providerInstances[0].serverUrl).toBe('ws://localhost:8787/api/v1/workspaces');
    expect(providerInstances[0].roomName).toBe('ws-1/room');
    expect(result.current.connected).toBe(false);

    act(() => {
      (providerInstances[0] as any).emit('status', { status: 'connected' });
    });
    expect(result.current.connected).toBe(false);
    act(() => (providerInstances[0] as any).emit('sync', true));
    expect(result.current.connected).toBe(true);
  });

  it('keeps the same room and presence subscription across presentation rerenders', () => {
    const presence = vi.fn();
    const { rerender, unmount } = renderHook(() =>
      useCollaboration('ws-1', null, null, { name: 'Dev', color: 'blue' }, presence)
    );
    act(() => {
      providerInstances[0].handlers.status[0]({ status: 'connected' });
      providerInstances[0].handlers.sync[0](true);
    });
    rerender();
    expect(providerInstances).toHaveLength(1);
    expect(providerInstances[0].disconnect).not.toHaveBeenCalled();
    expect(presence).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: 'connected',
        participants: expect.arrayContaining([
          expect.objectContaining({ name: 'Ada' }),
          expect.objectContaining({ name: 'Dev', local: true }),
        ]),
      })
    );
    unmount();
    expect(providerInstances[0].disconnect).toHaveBeenCalled();
  });
  it('preserves one document through reconnect, offline, failure, retry and token refresh', () => {
    const presence = vi.fn();
    const { result, rerender } = renderHook(
      ({ reconnect }) =>
        useCollaboration(
          'ws',
          null,
          null,
          { name: 'Dev', color: 'blue', userId: 'user' },
          presence,
          undefined,
          0,
          { reconnect }
        ),
      { initialProps: { reconnect: 0 } }
    );
    const room = providerInstances[0];
    expect(result.current.state).toBe('connecting');
    act(() => {
      room.handlers.status[0]({ status: 'connected' });
      room.handlers.sync[0](true);
    });
    expect(result.current.state).toBe('connected');
    const count = presence.mock.calls.length;
    const changed = room.awareness.on.mock.calls.find((call) => call[0] === 'change')?.[1];
    act(() => changed({ added: [], updated: [1], removed: [] }));
    expect(presence.mock.calls.length).toBe(count);
    act(() => room.handlers.status[0]({ status: 'disconnected' }));
    expect(result.current.state).toBe('reconnecting');
    expect(result.current.participants).toEqual([]);
    act(() => window.dispatchEvent(new Event('offline')));
    expect(result.current.state).toBe('offline');
    act(() => window.dispatchEvent(new Event('online')));
    expect(result.current.state).toBe('reconnecting');
    act(() => room.handlers['connection-error'][0](new Error('network')));
    expect(result.current.state).toBe('failed');
    rerender({ reconnect: 1 });
    expect(result.current.state).toBe('reconnecting');
    expect(providerInstances).toHaveLength(1);
    expect(room.connect).toHaveBeenCalledTimes(3);
    mockAuthState.accessToken = 'renewed-token';
    rerender({ reconnect: 1 });
    expect(room.params.token).toBe('renewed-token');
    expect(providerInstances).toHaveLength(1);
    act(() => {
      room.handlers.status[0]({ status: 'connected' });
      room.handlers.sync[0](true);
    });
    expect(result.current.state).toBe('connected');
  });

  it('stops asking the room with an expired token until a new one arrives (BUG-056)', () => {
    const now = Math.floor(Date.now() / 1000);
    mockAuthState.expiresAt = now + 60;
    const { result, rerender } = renderHook(() =>
      useCollaboration('ws', null, null, { name: 'Ada', color: 'blue' })
    );
    const room = providerInstances[0];
    expect(room.shouldReconnect({ code: 1006 })).toBe(true);
    expect(room.shouldReconnect({ code: 4403 })).toBe(false);

    // A hidden tab gets no new token, so every further attempt would be refused.
    vi.spyOn(Date, 'now').mockReturnValue((now + 61) * 1000);
    expect(room.shouldReconnect({ code: 1006 })).toBe(false);
    act(() => room.handlers.closed[0]({ code: 1006, reason: '' }));
    expect(result.current.state).toBe('failed');

    room.connect.mockClear();
    mockAuthState.accessToken = 'renewed-token';
    mockAuthState.expiresAt = now + 3600;
    rerender();
    expect(room.params.token).toBe('renewed-token');
    expect(room.connect).toHaveBeenCalledTimes(1);
    expect(providerInstances).toHaveLength(1);
  });

  it('does not open a socket while membership is unverified', () => {
    const { result, rerender } = renderHook(
      ({ allowed }) =>
        useCollaboration(
          'private',
          null,
          null,
          { name: 'Dev', color: 'blue' },
          undefined,
          undefined,
          0,
          { roomAllowed: allowed }
        ),
      { initialProps: { allowed: false } }
    );
    expect(providerInstances).toHaveLength(0);
    expect(result.current.participants).toEqual([]);
    rerender({ allowed: true });
    expect(providerInstances).toHaveLength(1);
    rerender({ allowed: false });
    expect(providerInstances[0].disconnect).toHaveBeenCalled();
    expect(result.current.participants).toEqual([]);
  });

  it('ignores a late file load after switching to another Monaco model', async () => {
    mockAuthState.accessToken = undefined;
    const a = monaco.editor.createModel('', 'typescript', monaco.Uri.parse('src/late.ts'));
    const b = monaco.editor.createModel('', 'typescript', monaco.Uri.parse('src/current.ts'));
    let current = a;
    const editor = { getModel: () => current } as monaco.editor.IStandaloneCodeEditor;
    let resolveA!: (response: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) =>
      String(url).includes('late.ts')
        ? new Promise((resolve) => {
            resolveA = resolve;
          })
        : Promise.resolve(Response.json({ ok: true, content: 'current source' }))
    );
    useEditorStore.setState({
      files: {},
      openFiles: ['src/late.ts', 'src/current.ts'],
      activeFilePath: 'src/late.ts',
    });
    const view = renderHook(
      ({ path, model }) =>
        useCollaboration('ws', path, editor, { name: 'Dev', color: 'blue' }, undefined, model),
      { initialProps: { path: 'src/late.ts', model: a } }
    );
    current = b;
    act(() => useEditorStore.setState({ activeFilePath: 'src/current.ts' }));
    view.rerender({ path: 'src/current.ts', model: b });
    await waitFor(() => expect(b.getValue()).toBe('current source'));
    await act(async () => resolveA(Response.json({ ok: true, content: 'late source' })));
    expect(b.getValue()).toBe('current source');
    expect(a.getValue()).toBe('');
    expect(useEditorStore.getState().files['src/current.ts'].dirty).toBe(false);
    view.unmount();
    a.dispose();
    b.dispose();
  });
  it('keeps offline edits if the shared document had a different concurrent change', async () => {
    const path = 'src/conflict.ts';
    const model = monaco.editor.createModel('', 'typescript', monaco.Uri.parse(path));
    const editor = { getModel: () => model } as monaco.editor.IStandaloneCodeEditor;
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ ok: true, content: 'disk baseline' })
    );
    useEditorStore.setState({ files: {}, openFiles: [path], activeFilePath: path });
    const view = renderHook(() =>
      useCollaboration(
        'conflict-workspace',
        path,
        editor,
        { name: 'Dev', color: 'blue' },
        undefined,
        model
      )
    );
    await waitFor(() => expect(model.getValue()).toBe('disk baseline'));
    act(() => model.setValue('local edit'));
    const room = providerInstances[0];
    room.doc.getText(path).insert(0, 'remote edit');
    act(() => room.handlers.sync[0](true));
    await waitFor(() =>
      expect(useEditorStore.getState().files[path].syncError).toContain('shared document changed')
    );
    expect(model.getValue()).toBe('local edit');
    expect(room.doc.getText(path).toString()).toBe('remote edit');
    expect(useEditorStore.getState().files[path].dirty).toBe(true);
    view.unmount();
    model.dispose();
  });
  describe('opening a file that the room does not have (BUG-066)', () => {
    const path = 'src/new.ts';
    const setup = async (canFill: boolean) => {
      const model = monaco.editor.createModel('', 'typescript', monaco.Uri.parse(path));
      // The binding needs a real editor, and these tests only need the shared text.
      const editor = {
        getModel: () => model,
        onDidChangeCursorSelection: () => ({ dispose() {} }),
        createDecorationsCollection: () => ({ set() {}, clear() {} }),
        deltaDecorations: () => [],
      } as unknown as monaco.editor.IStandaloneCodeEditor;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        Response.json({ ok: true, content: 'from disk' })
      );
      useEditorStore.setState({ files: {}, openFiles: [path], activeFilePath: path });
      const view = renderHook(() =>
        useCollaboration('ws', path, editor, { name: 'Dev', color: 'blue' }, undefined, model)
      );
      const room = providerInstances[0] as any;
      room.ws = { send: vi.fn() };
      const receive = (fill: RoomFill) =>
        act(async () =>
          room.messageHandlers[ROOM_FILL_MESSAGE](null, { arr: encodeRoomFill(fill) })
        );
      const connect = async () => {
        await act(async () => room.handlers.status[0]({ status: 'connected' }));
        const greeting = canFill ? encodeRoomFill([]) : new Uint8Array();
        await act(async () => room.messageHandlers[0](null, { arr: greeting, pos: 0 }));
        await act(async () => room.handlers.sync[0](true));
      };
      await connect();
      return {
        model,
        room,
        receive,
        connect,
        text: () => room.doc.getText(path).toString(),
        file: () => useEditorStore.getState().files[path],
        end: () => {
          view.unmount();
          model.dispose();
        },
      };
    };

    it('asks the room and never inserts the text itself', async () => {
      // `setupTests.ts` replaces the binding, which would show the text of the room.
      const bind = vi.spyOn(YjsMonacoAdapter.prototype, 'bind');
      const page = await setup(true);
      await waitFor(() => expect(page.room.ws.send).toHaveBeenCalledTimes(1));
      expect(decodeRoomFill(page.room.ws.send.mock.calls[0][0])).toEqual([path, 'from disk']);
      expect(page.text()).toBe('');
      expect(page.model.getValue()).toBe('from disk');
      expect(bind).not.toHaveBeenCalled();
      act(() => page.room.doc.getText(path).insert(0, 'from the room'));
      await page.receive([path]);
      await waitFor(() => expect(bind).toHaveBeenCalledTimes(1));
      expect(page.text()).toBe('from the room');
      expect(page.file().state).toBe('ready');
      page.end();
    });

    it('inserts the text itself in an older room', async () => {
      const page = await setup(false);
      await waitFor(() => expect(page.text()).toBe('from disk'));
      expect(page.room.ws.send).not.toHaveBeenCalled();
      page.end();
    });

    it('keeps the file usable without the room, and shares later edits after it returns', async () => {
      const page = await setup(true);
      await waitFor(() => expect(page.room.ws.send).toHaveBeenCalledTimes(1));
      await act(async () => page.room.handlers.status[0]({ status: 'disconnected' }));
      await waitFor(() => expect(page.file().state).toBe('ready'));
      expect(page.model.getValue()).toBe('from disk');
      expect(page.text()).toBe('');
      act(() => page.model.setValue('from disk, edited'));
      await page.connect();
      await waitFor(() => expect(page.room.ws.send).toHaveBeenCalledTimes(2));
      // The first request arrived after all.
      act(() => page.room.doc.getText(path).insert(0, 'from disk'));
      await page.receive([path]);
      await waitFor(() => expect(page.text()).toBe('from disk, edited'));
      expect(page.file().dirty).toBe(true);
      page.end();
    });
  });

  it('derives wss:// URL from VITE_API_URL when VITE_WS_URL is unset', () => {
    vi.stubEnv('VITE_API_URL', 'https://co-vibe-api.workers.dev/');

    renderHook(() => useCollaboration('ws-prod', null, null, { name: 'Dev', color: '#38bdf8' }));

    expect(providerInstances).toHaveLength(1);
    expect(providerInstances[0].serverUrl).toBe('wss://co-vibe-api.workers.dev/api/v1/workspaces');
  });

  it('uses explicit VITE_WS_URL when configured', () => {
    vi.stubEnv('VITE_API_URL', 'https://co-vibe-api.workers.dev');
    vi.stubEnv('VITE_WS_URL', 'wss://realtime.co-vibe.dev/');

    renderHook(() => useCollaboration('ws-custom', null, null, { name: 'Dev', color: '#38bdf8' }));

    expect(providerInstances).toHaveLength(1);
    expect(providerInstances[0].serverUrl).toBe('wss://realtime.co-vibe.dev/api/v1/workspaces');
  });

  it('resets connected and synced states when workspaceId or token changes or clears', () => {
    const { result, rerender } = renderHook(
      ({ wsId }: { wsId: string }) =>
        useCollaboration(wsId, null, null, { name: 'Dev', color: '#38bdf8' }),
      { initialProps: { wsId: 'ws-a' } }
    );

    act(() => {
      (providerInstances[0] as any).emit('status', { status: 'connected' });
      (providerInstances[0] as any).emit('sync', true);
    });
    expect(result.current.connected).toBe(true);
    expect(result.current.synced).toBe(true);

    // Switching workspaceId must reset connected & synced immediately
    rerender({ wsId: 'ws-b' });
    expect(result.current.connected).toBe(false);
    expect(result.current.synced).toBe(false);
    expect(providerInstances[0].disconnect).toHaveBeenCalledTimes(1);

    act(() => {
      (providerInstances[1] as any).emit('status', { status: 'connected' });
      (providerInstances[1] as any).emit('sync', true);
    });
    expect(result.current.connected).toBe(true);
    expect(result.current.synced).toBe(true);

    // Clearing token or workspaceId must not leave stale connected/synced=true
    mockAuthState.accessToken = undefined;
    rerender({ wsId: '' });
    expect(result.current.connected).toBe(false);
    expect(result.current.synced).toBe(false);
  });
});
