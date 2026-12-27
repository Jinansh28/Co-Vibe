// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { ROOM_ACCESS_DENIED_CLOSE, ROOM_SAVE_STATUS_MESSAGE } from '@co-vibe/protocol';
import * as Y from 'yjs';
import { useCollaboration } from './useCollaboration.js';

vi.mock('../auth/useAuth.js', () => ({
  useAuth: () => ({ session: { access_token: 'fixture-token' } }),
}));

/** The actual y-websocket provider runs here. Only the browser socket is replaced. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  binaryType = '';
  onopen?: () => void;
  onmessage?: (event: { data: ArrayBuffer }) => void;
  onclose?: (event: { code: number }) => void;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(_data?: unknown) {}
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  receive(...bytes: number[]) {
    this.onmessage?.({ data: new Uint8Array(bytes).buffer });
  }
}

describe('room status', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports a failed save, its recovery, and starts clean on a new connection', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, rerender } = renderHook(
      ({ reconnect }) =>
        useCollaboration('ws-1', null, null, { name: 'Dev', color: 'blue' }, undefined, null, 0, {
          reconnect,
        }),
      { initialProps: { reconnect: 0 } }
    );
    const socket = FakeWebSocket.instances[0];
    act(() => socket.open());
    expect(result.current.saveFailed).toBeUndefined();
    act(() => socket.receive(ROOM_SAVE_STATUS_MESSAGE, 0));
    expect(result.current.saveFailed).toBe(true);
    act(() => socket.receive(ROOM_SAVE_STATUS_MESSAGE, 1));
    expect(result.current.saveFailed).toBeUndefined();

    act(() => socket.receive(ROOM_SAVE_STATUS_MESSAGE, 0));
    rerender({ reconnect: 1 });
    // Losing the connection is not evidence that the document was saved.
    expect(result.current.saveFailed).toBe(true);
    act(() => FakeWebSocket.instances[FakeWebSocket.instances.length - 1].open());
    expect(result.current.saveFailed).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });

  describe('a copy of edits that the room cannot save', () => {
    const open = (userId = 'alice', readOnly = false) =>
      renderHook(() =>
        useCollaboration(
          'ws-1',
          null,
          null,
          { name: 'Dev', color: 'blue', userId },
          undefined,
          null,
          0,
          { readOnly }
        )
      );
    const latest = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    /** Yjs sync messages: 0 0 asks with a state vector, 0 1 answers with an update. */
    const message = (kind: number, body: Uint8Array) => {
      const length = [];
      let rest = body.length;
      for (; rest > 127; rest >>= 7) length.push((rest & 127) | 128);
      return [0, kind, ...length, rest, ...body];
    };
    const answer = (room: Y.Doc) => message(1, Y.encodeStateAsUpdate(room));
    const edit = (text: string) => {
      const doc = new Y.Doc();
      doc.getText('a.ts').insert(0, text);
      return doc;
    };
    /** What the browser sends when the room says that it has nothing. */
    const sent = () => {
      const socket = latest();
      const room = new Y.Doc();
      const answers: number[][] = [];
      socket.send = (data) => void answers.push([...(data as Uint8Array)]);
      act(() => socket.receive(...message(0, Y.encodeStateVector(room))));
      for (const [type, kind, ...rest] of answers) {
        if (type !== 0 || kind !== 1) continue;
        Y.applyUpdate(room, new Uint8Array(rest.slice(rest.findIndex((byte) => byte < 128) + 1)));
      }
      return room.getText('a.ts').toString();
    };
    beforeEach(() => {
      vi.useFakeTimers();
      localStorage.clear();
    });
    afterEach(() => vi.useRealTimers());

    it('survives closing the page, is sent again, and is deleted once the room has it', () => {
      const first = open();
      act(() => latest().open());
      act(() => latest().receive(...answer(edit('before '))));
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 0, 2));
      expect(first.result.current).toMatchObject({ saveLimit: 'reached', copyKept: true });
      // This edit is only in the page when it closes.
      act(() => latest().receive(...answer(edit('after '))));
      first.unmount();

      const second = open();
      act(() => latest().open());
      expect(sent()).toContain('before ');
      expect(sent()).toContain('after ');
      act(() => latest().receive(...answer(new Y.Doc())));
      const asked: number[][] = [];
      latest().send = (data) => void asked.push([...(data as Uint8Array)]);
      act(() => void vi.advanceTimersByTime(30_000));
      expect(asked).toContainEqual([ROOM_SAVE_STATUS_MESSAGE]);
      // Silence, or a status that does not answer the question, proves nothing.
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 1));
      expect(localStorage.length).toBe(1);
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 1, 0, 1));
      expect(localStorage.length).toBe(0);
      second.unmount();
    });

    it('is kept as long as the room still cannot save', () => {
      open().unmount();
      const { result } = open();
      act(() => latest().open());
      act(() => latest().receive(...answer(edit('text'))));
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 0, 2));
      act(() => void vi.advanceTimersByTime(60_000));
      expect(localStorage.length).toBe(1);
      expect(result.current.copyKept).toBe(true);

      // The room saves again. The page compares everything once more before it deletes the copy.
      const connections = FakeWebSocket.instances.length;
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 1));
      expect(FakeWebSocket.instances.length).toBe(connections + 1);
      expect(localStorage.length).toBe(1);
    });

    it('is never given to another person, and a viewer keeps none', () => {
      const alice = open('alice');
      act(() => latest().open());
      act(() => latest().receive(...answer(edit('of alice'))));
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 0, 2));
      alice.unmount();
      const bob = open('bob');
      act(() => latest().open());
      expect(sent()).toBe('');
      bob.unmount();

      localStorage.clear();
      const { result } = open('carol', true);
      act(() => latest().open());
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 0, 2));
      expect(result.current.saveFailed).toBe(true);
      expect(result.current.copyKept).toBeUndefined();
      expect(localStorage.length).toBe(0);
    });

    it('says so when the browser has no room for it', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      const { result } = open();
      act(() => latest().open());
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 0, 2));
      expect(result.current.saveFailed).toBe(true);
      expect(result.current.copyKept).toBeUndefined();
      const closing = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(closing);
      expect(closing.defaultPrevented).toBe(true);
    });

    it('is already kept near the limit, before a save is refused', () => {
      const { result } = open();
      act(() => latest().open());
      act(() => latest().receive(ROOM_SAVE_STATUS_MESSAGE, 1, 1));
      expect(result.current).toMatchObject({ saveLimit: 'near' });
      expect(result.current.saveFailed).toBeUndefined();
      expect(localStorage.length).toBe(1);
      const closing = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(closing);
      expect(closing.defaultPrevented).toBe(false);
    });
  });

  it('reports a denied connection once and does not reconnect by itself', () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(
        ({ reconnect }) =>
          useCollaboration('ws-1', null, null, { name: 'Dev', color: 'blue' }, undefined, null, 0, {
            reconnect,
          }),
        { initialProps: { reconnect: 0 } }
      );
      act(() => FakeWebSocket.instances[0].open());
      act(() => FakeWebSocket.instances[0].drop(ROOM_ACCESS_DENIED_CLOSE));
      expect(result.current).toMatchObject({ state: 'failed', accessDenied: true });
      act(() => void vi.advanceTimersByTime(30_000));
      expect(FakeWebSocket.instances).toHaveLength(1);

      rerender({ reconnect: 1 });
      expect(FakeWebSocket.instances).toHaveLength(2);
      expect(result.current.accessDenied).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconnects by itself when authorization is unavailable and keeps the document', () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() =>
        useCollaboration('ws-1', null, null, { name: 'Dev', color: 'blue' })
      );
      act(() => FakeWebSocket.instances[0].open());
      act(() => FakeWebSocket.instances[0].drop(1013));
      expect(result.current.accessDenied).toBeUndefined();
      act(() => void vi.advanceTimersByTime(3000));
      expect(FakeWebSocket.instances.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
