import { useCallback, useEffect, useRef, useState } from 'react';
import {
  forgetRuntimeGrant,
  pairWithRuntime,
  readRuntimeStatus,
  type PairingDetails,
  type RuntimeStatus,
} from '../../lib/runtimeConfig.js';

export type ConnectionState =
  'disconnected' | 'pairing' | 'connecting' | 'connected' | 'lost' | 'error';
export const connectionLabels: Record<ConnectionState, string> = {
  disconnected: 'Disconnected',
  pairing: 'Pairing',
  connecting: 'Connecting',
  connected: 'Connected',
  lost: 'Connection lost',
  error: 'Error',
};

const offline: RuntimeStatus = { status: 'offline' };
export function useRuntimeConnection(
  workspaceId?: string | null,
  accessToken?: string,
  userId?: string,
  pollIntervalMs = 15000
) {
  const scope = JSON.stringify([workspaceId, userId || accessToken]);
  const [currentScope, setCurrentScope] = useState(scope);
  const [status, setStatus] = useState<RuntimeStatus>(offline);
  const [opened, setOpened] = useState(false);
  const [checked, setChecked] = useState(false);
  const [wasConnected, setWasConnected] = useState(false);
  const [attempt, setAttempt] = useState<'requesting' | 'approval' | 'confirming' | null>(null);
  const [challenge, setChallenge] = useState<PairingDetails>();
  const [error, setError] = useState<string>();
  const request = useRef<AbortController | null>(null);
  const probe = useRef<AbortController | null>(null);

  const shown = useRef<RuntimeStatus>(offline);
  const missed = useRef(false);

  const publish = useCallback((next: RuntimeStatus) => {
    setChecked(true);
    // On a slow connection a single check may get no answer. That ends nothing: the runtime and
    // the Worker still check every request. Two in a row are shown as a lost connection.
    const { status, expiresAt = 0 } = shown.current;
    const keep =
      next.unconfirmed && !missed.current && status === 'paired' && expiresAt > Date.now();
    missed.current = Boolean(next.unconfirmed);
    if (keep) return;
    shown.current = next;
    setStatus(next);
    if (next.status === 'paired') {
      setWasConnected(true);
      setError(undefined);
    }
  }, []);

  const check = useCallback(async () => {
    if (request.current || probe.current) return;
    const controller = new AbortController();
    probe.current = controller;
    try {
      const result = await readRuntimeStatus(workspaceId, controller.signal);
      if (probe.current === controller && !controller.signal.aborted) publish(result);
    } finally {
      if (probe.current === controller) probe.current = null;
    }
  }, [workspaceId, publish]);

  useEffect(() => {
    setCurrentScope(scope);
    shown.current = offline;
    missed.current = false;
    setStatus(offline);
    setOpened(false);
    setChecked(false);
    setWasConnected(false);
    setAttempt(null);
    setChallenge(undefined);
    setError(undefined);
    void check();
    const timer = setInterval(() => void check(), pollIntervalMs);
    return () => {
      clearInterval(timer);
      probe.current?.abort();
      probe.current = null;
      request.current?.abort();
      request.current = null;
    };
  }, [scope, check, pollIntervalMs]);

  async function connect() {
    if (request.current || !workspaceId || !accessToken || status.status === 'paired') return;
    const controller = new AbortController();
    request.current = controller;
    probe.current?.abort();
    probe.current = null;
    setAttempt('requesting');
    setError(undefined);
    setChallenge(undefined);
    const active = () => request.current === controller && !controller.signal.aborted;
    let granted = false;
    try {
      const before = await readRuntimeStatus(workspaceId, controller.signal);
      if (!active()) return;
      publish(before);
      if (before.status === 'paired') return;
      if (before.status === 'offline' || !before.runtimeId) {
        // Shown as it is. The check below would take a text about the "network" for a failed request.
        setError(before.detail || 'Start the local runtime and try again.');
        return;
      }
      await pairWithRuntime(
        workspaceId,
        accessToken,
        (details) => {
          if (active()) {
            setChallenge(details);
            setAttempt('approval');
          }
        },
        controller.signal
      );
      granted = true;
      if (!active()) return;
      setChallenge(undefined);
      setAttempt('confirming');
      const confirmed = await readRuntimeStatus(workspaceId, controller.signal);
      if (!active()) return;
      publish(confirmed);
      if (confirmed.status !== 'paired')
        throw new Error('The daemon did not confirm the connection. Check the runtime and retry.');
    } catch (cause) {
      if (active()) {
        const message = cause instanceof Error ? cause.message : '';
        setError(
          cause instanceof DOMException && cause.name === 'TimeoutError'
            ? 'Connection timed out. Check the daemon and try again.'
            : !message || /failed to fetch|network|load failed/i.test(message)
              ? 'Could not reach the pairing service. Check the local runtime and your network, then retry.'
              : message
        );
      }
    } finally {
      if (granted && controller.signal.aborted && request.current === controller)
        forgetRuntimeGrant(workspaceId);
      if (request.current === controller) {
        request.current = null;
        setAttempt(null);
        setChallenge(undefined);
      }
    }
  }

  function cancel() {
    request.current?.abort();
    setChallenge(undefined);
    setAttempt(null);
    setError(undefined);
  }
  function disconnect() {
    if (!workspaceId || request.current) return;
    probe.current?.abort();
    probe.current = null;
    forgetRuntimeGrant(workspaceId);
    shown.current = {
      ...shown.current,
      status: 'unpaired',
      expiresAt: undefined,
      detail: undefined,
    };
    setStatus(shown.current);
    setWasConnected(false);
    setError(undefined);
  }

  const scoped = currentScope === scope;
  const visibleStatus = scoped ? status : offline;
  const state: ConnectionState = !scoped
    ? 'disconnected'
    : attempt === 'approval'
      ? 'pairing'
      : attempt
        ? 'connecting'
        : status.status === 'paired'
          ? 'connected'
          : error
            ? 'error'
            : wasConnected
              ? 'lost'
              : 'disconnected';
  return {
    status: visibleStatus,
    state,
    checked: scoped && checked,
    opened: scoped && opened,
    challenge: scoped ? challenge : undefined,
    error: scoped ? error : undefined,
    canPair: Boolean(workspaceId && accessToken),
    attempt: scoped ? attempt : null,
    open: () => setOpened(true),
    close: () => setOpened(false),
    connect,
    cancel,
    disconnect,
    check,
  };
}
export type RuntimeConnection = ReturnType<typeof useRuntimeConnection>;
