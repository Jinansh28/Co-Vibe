import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { YjsMonacoAdapter, presenceName } from '@co-vibe/collaboration';
import {
  decodeRoomFill,
  encodeRoomFill,
  ROOM_ACCESS_DENIED_CLOSE,
  ROOM_FILL_MAX_PATH,
  ROOM_FILL_MESSAGE,
  ROOM_SAVE_STATUS_MESSAGE,
} from '@co-vibe/protocol';
import type { editor } from 'monaco-editor';
import { useAuth } from '../auth/useAuth.js';
import type { AccessState } from './useWorkspaceAccess.js';
import { fetchRuntime } from '../../lib/runtimeConfig.js';
import { getWsBaseUrl } from '../../lib/apiConfig.js';
import { useEditorStore } from '../editor/useEditorStore.js';
import { getEditorModel } from '../editor/editorModels.js';
import {
  emptyCollaboration,
  readParticipants,
  validSharedPath,
  type CollaborationSnapshot,
  type CollaborationState,
  type PresenceProfile,
} from './presence.js';
import {
  applyUnsavedCopy,
  dropUnsavedCopy,
  hasUnsavedCopy,
  keepUnsavedCopy,
  nextReset,
} from './unsavedCopy.js';

/** Then the page asks the room whether everything is saved, before it deletes its copy. */
const COPY_ARRIVED_MS = 30_000;
const COPY_INTERVAL_MS = 1000;
const MESSAGE_SYNC = 0;

/**
 * `filled`: the room has a text for the file, and this browser has received it. `unsupported`: an
 * older room, where the browser inserts the text. `disconnected`: ask again after the next sync.
 */
type FillResult = 'filled' | 'unsupported' | 'disconnected';

export function useCollaboration(
  workspaceId: string,
  filePath: string | null,
  editorInstance: editor.IStandaloneCodeEditor | null,
  userState: PresenceProfile,
  onPresence?: (snapshot: CollaborationSnapshot) => void,
  model?: editor.ITextModel | null,
  retry = 0,
  options: {
    roomAllowed?: boolean;
    readOnly?: boolean;
    reconnect?: number;
    accessState?: AccessState;
  } = {}
) {
  const { roomAllowed = true, readOnly = false, reconnect = 0, accessState } = options;
  const docRef = useRef<Y.Doc | null>(null);
  const providerRef = useRef<WebsocketProvider | null>(null);
  const bindingRef = useRef<YjsMonacoAdapter | null>(null);
  const profile = useRef(userState);
  profile.current = userState;
  const notify = useRef(onPresence);
  notify.current = onPresence;
  const [snapshot, setSnapshot] = useState<CollaborationSnapshot>(emptyCollaboration);
  const [syncedDoc, setSyncedDoc] = useState<Y.Doc | null>(null);
  const initialized = useRef(new Set<string>());
  const fillRoom = useRef<(path: string, text: string) => Promise<FillResult>>(
    async () => 'disconnected'
  );
  /** True while the open file waits for a connection to be shared. */
  const waitsForRoom = useRef(false);
  const [roomReturned, setRoomReturned] = useState(0);
  const { session } = useAuth();
  const token = session?.access_token;
  const hasToken = Boolean(token);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const expiresAt = useRef(session?.expires_at);
  expiresAt.current = session?.expires_at;
  const refreshProfile = useRef<() => void>(() => {});
  const lastRetry = useRef(reconnect);
  const reconnectRoom = useRef<() => void>(() => {});

  useEffect(() => {
    if (!workspaceId) return;
    const bridge = {
      workspaceId,
      read: (id: string, path: string) => {
        const doc = docRef.current;
        return id === workspaceId && doc?.share.has(path)
          ? doc.getText(path).toString()
          : undefined;
      },
      replace: (id: string, path: string, expected: string | undefined, content: string) => {
        if (id !== workspaceId || readOnly) return false;
        const doc = docRef.current;
        if (!doc?.share.has(path)) return expected === undefined;
        const text = doc.getText(path);
        if (text.toString() !== expected) return false;
        if (text.toString() !== content)
          doc.transact(() => {
            text.delete(0, text.length);
            text.insert(0, content);
          });
        return true;
      },
    };
    useEditorStore.getState().registerReviewBridge(bridge);
    return () => {
      if (useEditorStore.getState().reviewBridge === bridge)
        useEditorStore.getState().registerReviewBridge(null);
    };
  }, [workspaceId, readOnly]);

  useEffect(() => {
    setSnapshot(emptyCollaboration);
    notify.current?.(emptyCollaboration);
    setSyncedDoc(null);
    initialized.current.clear();
    if (!workspaceId || !hasToken || !roomAllowed) return;

    const doc = new Y.Doc();
    docRef.current = doc;
    // A viewer has no edits of their own, and the room would not accept a copy from them.
    const copyOwner = readOnly ? undefined : userState.userId;
    let hasCopy = Boolean(copyOwner) && hasUnsavedCopy(copyOwner!, workspaceId);
    if (hasCopy) applyUnsavedCopy(copyOwner!, workspaceId, doc);
    const provider = new WebsocketProvider(
      `${getWsBaseUrl()}/api/v1/workspaces`,
      `${workspaceId}/room`,
      doc,
      {
        connect: false,
        disableBc: true,
        params: { token: tokenRef.current! },
        // A hidden tab gets no new token, so the Worker would refuse every attempt of the night.
        // The next token connects again. The codes are the ones that y-websocket never retries.
        shouldReconnect: ({ code }) =>
          !(code >= 4400 && code < 4500) && !(expiresAt.current! * 1000 <= Date.now()),
      }
    );
    providerRef.current = provider;
    const awareness = provider.awareness;
    let state: CollaborationState = 'connecting';
    let transport = false;
    let synchronized = false;
    let hasSynced = false;
    let saveFailed = false;
    let saveLimit: CollaborationSnapshot['saveLimit'];
    let copyTimer: ReturnType<typeof setTimeout> | undefined;
    let arrivedTimer: ReturnType<typeof setTimeout> | undefined;
    let resetTimer: ReturnType<typeof setTimeout> | undefined;
    let accessDenied = false;
    let lastSignature = '';
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let offline = typeof navigator !== 'undefined' && !navigator.onLine;
    let connectionEpoch = 0;
    let knownPeers = new Map<number, unknown>();

    function publish() {
      if (disposed) return;
      const participants =
        state === 'connected'
          ? readParticipants(awareness.getStates(), doc.clientID, profile.current)
          : [];
      const sharedFiles = hasSynced ? [...doc.share.keys()].filter(validSharedPath).sort() : [];
      const next = {
        state,
        participants,
        sharedFiles,
        ...(saveFailed && { saveFailed }),
        ...(saveLimit && { saveLimit }),
        ...(saveFailed && hasCopy && { copyKept: true }),
        ...(accessDenied && { accessDenied }),
      };
      const signature = JSON.stringify(next);
      if (signature === lastSignature) return;
      lastSignature = signature;
      setSnapshot(next);
      notify.current?.(next);
    }
    function change(next: CollaborationState) {
      state = next;
      publish();
    }
    function armTimeout() {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        if (!synchronized && !offline) change('failed');
      }, 10000);
    }
    function updateProfile() {
      awareness.setLocalStateField('user', {
        ...profile.current,
        name: presenceName(profile.current.name),
      });
      publish();
    }
    refreshProfile.current = updateProfile;
    function presenceChanged() {
      // The room relays awareness updates without answering awareness queries.
      // Reannounce on first discovery or a peer connection epoch change. Awareness
      // retains metadata for departed clients, so its added event alone misses reconnects.
      const peers = new Map<number, unknown>();
      for (const [id, peer] of awareness.getStates()) {
        if (id !== doc.clientID) peers.set(id, peer.connectionEpoch);
      }
      const discovered = [...peers].some(
        ([id, epoch]) => !knownPeers.has(id) || knownPeers.get(id) !== epoch
      );
      knownPeers = peers;
      if (discovered && awareness.getLocalState()) updateProfile();
      publish();
    }
    /** Near the limit too, because the room may refuse a save after this page was closed. */
    const atRisk = () => saveFailed || saveLimit !== undefined;
    function keepCopy() {
      clearTimeout(copyTimer);
      copyTimer = undefined;
      if (!atRisk() || !copyOwner) return;
      hasCopy = keepUnsavedCopy(copyOwner, workspaceId, doc);
      publish();
    }
    function copySoon() {
      if (atRisk()) copyTimer ??= setTimeout(keepCopy, COPY_INTERVAL_MS);
    }
    /** Only the answer of the room proves that the text of the copy is saved. */
    function awaitArrival() {
      clearTimeout(arrivedTimer);
      if (!hasCopy || atRisk() || !transport || !synchronized) return;
      arrivedTimer = setTimeout(
        () => provider.ws?.send(Uint8Array.of(ROOM_SAVE_STATUS_MESSAGE)),
        COPY_ARRIVED_MS
      );
    }
    provider.messageHandlers[ROOM_SAVE_STATUS_MESSAGE] = (_reply, message) => {
      const [saved, limit, answer] = message.arr.subarray(message.pos);
      const wasAtRisk = atRisk();
      saveFailed = saved === 0;
      saveLimit = limit === 2 ? 'reached' : limit === 1 ? 'near' : undefined;
      clearTimeout(resetTimer);
      if (atRisk()) {
        clearTimeout(arrivedTimer);
        keepCopy();
      }
      if (saveFailed) {
        // Not everybody in the same second.
        const wait = nextReset().getTime() - Date.now() + Math.random() * 60_000;
        resetTimer = setTimeout(() => reconnectRoom.current(), wait);
      }
      if (answer && saved === 1 && hasCopy && !atRisk()) {
        hasCopy = false;
        dropUnsavedCopy(copyOwner!, workspaceId);
      }
      publish();
      // The room may have left the memory since, so compare the whole document once more.
      if (wasAtRisk && !atRisk() && hasCopy) reconnectRoom.current();
    };
    /** The browser asks before it closes a page whose edits are saved nowhere. */
    function askBeforeClosing(event: BeforeUnloadEvent) {
      keepCopy();
      if (saveFailed && copyOwner && !hasCopy) event.preventDefault();
    }
    let canFill = false;
    const fills = new Map<string, { result: Promise<FillResult>; end: (r: FillResult) => void }>();
    provider.messageHandlers[ROOM_FILL_MESSAGE] = (_reply, message) => {
      const fill = decodeRoomFill(message.arr);
      if (fill?.[0] !== undefined) fills.get(fill[0])?.end('filled');
    };
    const readSync = provider.messageHandlers[MESSAGE_SYNC];
    provider.messageHandlers[MESSAGE_SYNC] = (reply, message, ...rest) => {
      readSync(reply, message, ...rest);
      // The first message of the room ends with this if the room can fill a file.
      if (decodeRoomFill(message.arr.subarray(message.pos))?.length === 0) canFill = true;
    };
    function endFills() {
      canFill = false;
      for (const { end } of [...fills.values()]) end('disconnected');
    }
    fillRoom.current = async (path, text) => {
      if (disposed || !transport || !synchronized || !provider.ws) return 'disconnected';
      if (!canFill || path.length > ROOM_FILL_MAX_PATH) return 'unsupported';
      const waiting = fills.get(path);
      if (waiting) return waiting.result;
      let end!: (result: FillResult) => void;
      const result = new Promise<FillResult>((resolve) => {
        end = (value) => {
          fills.delete(path);
          resolve(value);
        };
      });
      fills.set(path, { result, end });
      provider.ws.send(encodeRoomFill([path, text]));
      return result;
    };
    awareness.on('change', presenceChanged);
    doc.on('update', publish);
    doc.on('update', copySoon);
    window.addEventListener('pagehide', keepCopy);
    window.addEventListener('beforeunload', askBeforeClosing);
    provider.on('status', (event: { status: string }) => {
      const wasConnected = transport;
      transport = event.status === 'connected';
      if (transport && !wasConnected) {
        // The room repeats the warning on connect, or after the resync, if it still applies.
        keepCopy();
        saveFailed = false;
        saveLimit = undefined;
        awareness.setLocalStateField('connectionEpoch', ++connectionEpoch);
      }
      if (!transport) {
        synchronized = false;
        endFills();
      }
      awaitArrival();
      if (offline) {
        change('offline');
        return;
      }
      if (transport && synchronized) {
        change('connected');
        return;
      }
      if (state !== 'failed') change(hasSynced ? 'reconnecting' : 'connecting');
      if (event.status === 'connecting' || transport) armTimeout();
    });
    provider.on('sync', (isSynced: boolean) => {
      synchronized = isSynced;
      awaitArrival();
      if (isSynced) {
        hasSynced = true;
        clearTimeout(timeout);
        setSyncedDoc(doc);
        if (waitsForRoom.current) setRoomReturned((count) => count + 1);
        if (transport && !offline) change('connected');
      } else if (!offline && state !== 'failed') change(hasSynced ? 'reconnecting' : 'connecting');
    });
    provider.on('connection-error', () => {
      if (!offline) change('failed');
    });
    provider.on('connection-close', (event: CloseEvent | null) => {
      accessDenied = event?.code === ROOM_ACCESS_DENIED_CLOSE;
      if (!offline && event && event.code >= 4400 && event.code <= 4499) change('failed');
    });
    provider.on('closed', () => {
      if (!offline) change('failed');
    });
    function connect() {
      if (offline) return;
      synchronized = false;
      accessDenied = false;
      change(hasSynced ? 'reconnecting' : 'connecting');
      armTimeout();
      updateProfile();
      provider.connect();
    }
    reconnectRoom.current = () => {
      if (offline) {
        change('offline');
        return;
      }
      provider.disconnect();
      connect();
    };
    function wentOffline() {
      offline = true;
      clearTimeout(timeout);
      provider.disconnect();
      change('offline');
    }
    function wentOnline() {
      offline = false;
      connect();
    }
    window.addEventListener('offline', wentOffline);
    window.addEventListener('online', wentOnline);
    updateProfile();
    if (offline) change('offline');
    else connect();

    return () => {
      keepCopy();
      disposed = true;
      endFills();
      clearTimeout(timeout);
      clearTimeout(copyTimer);
      clearTimeout(arrivedTimer);
      clearTimeout(resetTimer);
      window.removeEventListener('pagehide', keepCopy);
      window.removeEventListener('beforeunload', askBeforeClosing);
      window.removeEventListener('offline', wentOffline);
      window.removeEventListener('online', wentOnline);
      awareness.off('change', presenceChanged);
      doc.off('update', publish);
      doc.off('update', copySoon);
      bindingRef.current?.destroy();
      bindingRef.current = null;
      provider.destroy();
      doc.destroy();
      providerRef.current = null;
      docRef.current = null;
      reconnectRoom.current = () => {};
      refreshProfile.current = () => {};
    };
  }, [workspaceId, hasToken, roomAllowed, userState.userId, readOnly]);

  useEffect(() => {
    const provider = providerRef.current;
    if (provider && token && provider.params.token !== token) {
      provider.params.token = token;
      reconnectRoom.current();
    }
  }, [token]);
  useEffect(() => refreshProfile.current(), [userState.name, userState.color, userState.role]);
  useEffect(() => {
    if (lastRetry.current === reconnect) return;
    lastRetry.current = reconnect;
    reconnectRoom.current();
  }, [reconnect]);

  useEffect(() => {
    if (!filePath || !editorInstance || !model || model !== getEditorModel(filePath)) return;

    const path = filePath;
    const target = model;
    const activeEditor = editorInstance;
    const doc = docRef.current;
    const awareness = providerRef.current?.awareness;
    const yText =
      doc && syncedDoc === doc && (!readOnly || doc.share.has(path))
        ? doc.getText(path)
        : undefined;
    const controller = new AbortController();
    let cancelled = false;
    waitsForRoom.current = false;
    const store = useEditorStore.getState;
    const current = () =>
      !cancelled &&
      !target.isDisposed() &&
      editorInstance.getModel() === target &&
      store().activeFilePath === path &&
      docRef.current === doc;

    function updateDirty() {
      if (readOnly) return;
      const status = store().files[path];
      if (status?.state !== 'ready') return;
      const dirty = target.getValue() !== status.savedContent;
      if (dirty !== status.dirty) store().setFileStatus(path, { dirty });
    }
    const change = target.onDidChangeContent(updateDirty);

    async function attach() {
      if (readOnly) {
        if (!yText || !awareness) {
          store().setFileStatus(path, {
            state: 'error',
            error:
              accessState === 'denied'
                ? 'You do not have access to this project any more.'
                : accessState === 'unavailable'
                  ? 'Your access to this project could not be checked. Retry the connection.'
                  : 'This file is not currently shared in the collaboration room.',
          });
          return;
        }
        if (!current()) return;
        const binding = new YjsMonacoAdapter(yText, activeEditor, awareness, path, true);
        binding.bind();
        bindingRef.current = binding;
        store().setFileStatus(path, {
          state: 'ready',
          savedContent: yText.toString(),
          dirty: false,
          error: undefined,
          syncError: undefined,
        });
        return;
      }
      const old = store().files[path];
      let baseline = old?.savedContent;
      if (old?.state !== 'ready') {
        store().setFileStatus(path, { state: 'loading', error: undefined });
        const timeout = setTimeout(() => controller.abort(), 5000);
        try {
          const res = await fetchRuntime(
            '/api/v1/files/content?path=' + encodeURIComponent(path),
            { signal: controller.signal },
            workspaceId || undefined
          );
          const data = await res.json();
          if (!res.ok || !data.ok || typeof data.content !== 'string')
            throw new Error(data.error || 'Could not read this file.');
          baseline = data.content;
        } catch {
          if (!current()) return;
          if (!yText?.length && !initialized.current.has(path)) {
            store().setFileStatus(path, {
              state: 'error',
              error: 'Could not read this file. Check the runtime connection and retry.',
            });
            return;
          }
        } finally {
          clearTimeout(timeout);
        }
        if (!current()) return;
        if (baseline !== undefined && !yText) target.setValue(baseline);
      }

      if (!current()) return;
      if (yText && awareness) {
        if (!initialized.current.has(path)) {
          const content = old?.state === 'ready' ? target.getValue() : baseline;
          let insert = !yText.length && Boolean(content);
          if (insert) {
            const result = await fillRoom.current(path, content!);
            if (!current()) return;
            if (result === 'disconnected' && !yText.length) {
              // The file can be edited and saved. It is shared as soon as the room is back.
              if (old?.state !== 'ready') target.setValue(content!);
              waitsForRoom.current = true;
              store().setFileStatus(path, {
                state: 'ready',
                savedContent: baseline,
                dirty: target.getValue() !== baseline,
                error: undefined,
                syncError: undefined,
              });
              return;
            }
            insert = result === 'unsupported' && !yText.length;
          }
          if (insert) {
            yText.insert(0, content!);
          } else if (
            old?.state === 'ready' &&
            (old.dirty || target.getValue() !== content) &&
            target.getValue() !== yText.toString()
          ) {
            // Publish offline edits only if the shared document still matches the saved baseline.
            // The room may just have received an earlier state of the same edits.
            if (yText.toString() === baseline || yText.toString() === content) {
              doc!.transact(() => {
                yText.delete(0, yText.length);
                yText.insert(0, target.getValue());
              });
            } else {
              store().setFileStatus(path, {
                syncError:
                  'The shared document changed while disconnected. Save or copy your local edits before retrying sync.',
              });
              return;
            }
          }
          initialized.current.add(path);
        }
        const binding = new YjsMonacoAdapter(yText, activeEditor, awareness, path);
        binding.bind();
        bindingRef.current = binding;
      }
      store().setFileStatus(path, {
        state: 'ready',
        savedContent: baseline,
        dirty: target.getValue() !== baseline,
        error: undefined,
        syncError: undefined,
      });
    }
    void attach();

    return () => {
      cancelled = true;
      controller.abort();
      change.dispose();
      bindingRef.current?.destroy();
      bindingRef.current = null;
    };
  }, [
    filePath,
    editorInstance,
    model,
    syncedDoc,
    workspaceId,
    hasToken,
    retry,
    readOnly,
    roomAllowed,
    accessState,
    roomReturned,
  ]);

  return {
    ...snapshot,
    connected: snapshot.state === 'connected',
    synced: snapshot.state === 'connected',
  };
}
