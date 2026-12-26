import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { YjsMonacoAdapter, presenceName } from '@co-vibe/collaboration';
import { ROOM_ACCESS_DENIED_CLOSE, ROOM_SAVE_STATUS_MESSAGE } from '@co-vibe/protocol';
import type { editor } from 'monaco-editor';
import { useAuth } from '../auth/useAuth.js';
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

export function useCollaboration(
  workspaceId: string,
  filePath: string | null,
  editorInstance: editor.IStandaloneCodeEditor | null,
  userState: PresenceProfile,
  onPresence?: (snapshot: CollaborationSnapshot) => void,
  model?: editor.ITextModel | null,
  retry = 0,
  options: { roomAllowed?: boolean; readOnly?: boolean; reconnect?: number } = {}
) {
  const { roomAllowed = true, readOnly = false, reconnect = 0 } = options;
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
    provider.messageHandlers[ROOM_SAVE_STATUS_MESSAGE] = (_reply, message) => {
      saveFailed = message.arr[message.pos] === 0;
      publish();
    };
    awareness.on('change', presenceChanged);
    doc.on('update', publish);
    provider.on('status', (event: { status: string }) => {
      const wasConnected = transport;
      transport = event.status === 'connected';
      if (transport && !wasConnected) {
        // The room repeats the warning on connect, or after the resync, if it still applies.
        saveFailed = false;
        awareness.setLocalStateField('connectionEpoch', ++connectionEpoch);
      }
      if (!transport) synchronized = false;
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
      if (isSynced) {
        hasSynced = true;
        clearTimeout(timeout);
        setSyncedDoc(doc);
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
      disposed = true;
      clearTimeout(timeout);
      window.removeEventListener('offline', wentOffline);
      window.removeEventListener('online', wentOnline);
      awareness.off('change', presenceChanged);
      doc.off('update', publish);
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
            error: 'This file is not currently shared in the collaboration room.',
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
          if (!yText.length) {
            const content = old?.state === 'ready' ? target.getValue() : baseline;
            if (content) yText.insert(0, content);
          } else if (old?.dirty && target.getValue() !== yText.toString()) {
            // Publish offline edits only if the shared document still matches the saved baseline.
            if (yText.toString() === baseline) {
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
  ]);

  return {
    ...snapshot,
    connected: snapshot.state === 'connected',
    synced: snapshot.state === 'connected',
  };
}
