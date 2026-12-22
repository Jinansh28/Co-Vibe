// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { ROOM_SAVE_STATUS_MESSAGE } from '@co-vibe/protocol';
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
  send() {}
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(...bytes: number[]) {
    this.onmessage?.({ data: new Uint8Array(bytes).buffer });
  }
}

describe('room save status', () => {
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
});
