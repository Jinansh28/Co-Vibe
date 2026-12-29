import {
  PairingCodeResponseSchema,
  PairingTokenResponseSchema,
  RuntimeIdentitySchema,
  type PairingCodeResponse,
} from '@co-vibe/protocol';
import { apiUrl } from './apiConfig.js';

export const RUNTIME_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_RUNTIME_URL) ||
  'http://127.0.0.1:7890';

const grants = new Map<string, { token: string; expiresAt: number; runtimeId: string }>();
const pendingPairings = new Map<string, AbortController>();
export type PairingDetails = Pick<PairingCodeResponse, 'code' | 'expiresAt'>;
export type RuntimeConnectionStatus = 'paired' | 'unpaired' | 'offline';
export interface RuntimeStatus {
  status: RuntimeConnectionStatus;
  version?: string;
  runtimeId?: string;
  expiresAt?: number;
  detail?: string;
  /** Nobody answered in time whether the pairing is still valid. This is not a refusal. */
  unconfirmed?: true;
}
/** The runtime on this computer answers at once, or it is not there. */
const HEALTH_TIMEOUT_MS = 3000;
/** The runtime asks the Worker about the pairing and waits up to 10 seconds for the answer. */
const PAIRING_STATUS_TIMEOUT_MS = 12_000;

/** Browsers can block a site from reaching this computer. The name of that permission differs. */
async function browserBlocksRuntime(): Promise<boolean> {
  for (const name of ['loopback-network', 'local-network-access']) {
    try {
      const permission = await navigator.permissions.query({ name: name as PermissionName });
      if (permission.state === 'denied') return true;
    } catch {
      // This browser does not know the permission, so it says nothing about it.
    }
  }
  return false;
}

export function forgetRuntimeGrant(workspaceId: string) {
  pendingPairings.get(workspaceId)?.abort();
  pendingPairings.delete(workspaceId);
  grants.delete(workspaceId);
}
let sessionRevision = 0;

export function clearRuntimeGrants(): void {
  sessionRevision++;
  grants.clear();
  for (const controller of pendingPairings.values()) controller.abort();
  pendingPairings.clear();
}

export async function readRuntimeStatus(
  workspaceId: string | null | undefined,
  signal: AbortSignal
): Promise<RuntimeStatus> {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal.reason);
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });
  let timedOut = false;
  const expire = () => {
    timedOut = true;
    controller.abort();
  };
  let timer = setTimeout(expire, HEALTH_TIMEOUT_MS);
  try {
    let version: string | undefined;
    try {
      const response = await fetch(RUNTIME_URL + '/health', { signal: controller.signal });
      if (!response.ok)
        return { status: 'offline', detail: 'The daemon health check was unsuccessful.' };
      const health = await response.json();
      if (health.service !== 'local-runtime' || health.status !== 'ok')
        return {
          status: 'offline',
          detail: 'The address did not return a healthy Co-Vibe runtime.',
        };
      version = typeof health.version === 'string' ? health.version : undefined;
    } catch {
      return {
        status: 'offline',
        detail: timedOut
          ? 'The daemon health check timed out. Retry when it is running.'
          : (await browserBlocksRuntime())
            ? 'This browser blocks the connection to your computer. Open the site settings next to the address, allow local network access, then reload the page.'
            : 'Could not reach the local daemon. Check that it is running, and that this browser allows the site to access the local network.',
      };
    }
    clearTimeout(timer);
    timer = setTimeout(expire, PAIRING_STATUS_TIMEOUT_MS);
    const grant = workspaceId ? grants.get(workspaceId) : undefined;
    try {
      const response = await fetchRuntime(
        '/api/v1/pairing/status',
        { signal: controller.signal },
        workspaceId || undefined
      );
      if (!response.ok)
        return {
          status: 'unpaired',
          version,
          unconfirmed: true,
          detail: 'The daemon responded, but its pairing status is unavailable.',
        };
      const data = await response.json();
      const identity = RuntimeIdentitySchema.parse(data);
      if (typeof data.paired !== 'boolean') throw new Error('Invalid pairing status');
      if (
        data.paired &&
        workspaceId &&
        grant &&
        grant === grants.get(workspaceId) &&
        grant.runtimeId === identity.runtimeId &&
        grant.expiresAt > Date.now()
      )
        return {
          status: 'paired',
          version,
          runtimeId: identity.runtimeId,
          expiresAt: grant.expiresAt,
        };
      if (workspaceId && grant && grant === grants.get(workspaceId)) grants.delete(workspaceId);
      return { status: 'unpaired', version, runtimeId: identity.runtimeId };
    } catch {
      return {
        status: 'unpaired',
        version,
        unconfirmed: true,
        detail: timedOut
          ? 'The daemon pairing status check timed out.'
          : 'The daemon is reachable, but pairing status could not be checked.',
      };
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export async function pairWithRuntime(
  workspaceId: string,
  accessToken: string,
  showCode: (details: PairingDetails) => void,
  signal: AbortSignal
): Promise<void> {
  if (pendingPairings.has(workspaceId))
    throw new Error('A pairing request is already in progress.');
  const controller = new AbortController();
  pendingPairings.set(workspaceId, controller);
  const revision = sessionRevision;
  const cancelled = controller.signal;
  const cancel = () => controller.abort(signal.reason);
  if (signal.aborted) cancel();
  else signal.addEventListener('abort', cancel, { once: true });
  let deadline = setTimeout(
    () => controller.abort(new Error('Connection timed out. Check the daemon and try again.')),
    15000
  );
  try {
    const setupSignal = cancelled;
    const status = await fetchRuntime(
      '/api/v1/pairing/status',
      { signal: setupSignal },
      workspaceId
    );
    if (!status.ok) throw new Error('Local runtime unavailable. Start it and try again.');
    const identityResult = RuntimeIdentitySchema.safeParse(await status.json().catch(() => null));
    if (!identityResult.success)
      throw new Error('The daemon returned an invalid runtime identity.');
    const identity = identityResult.data;
    const challengeResponse = await fetch(
      apiUrl('/api/v1/workspaces/' + encodeURIComponent(workspaceId) + '/runtime/pairing'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken },
        body: JSON.stringify(identity),
        signal: setupSignal,
      }
    );
    if (!challengeResponse.ok)
      throw new Error(
        challengeResponse.status === 403
          ? 'Runtime pairing requires workspace write access.'
          : 'Could not request a pairing code. Try again.'
      );
    const challengeResult = PairingCodeResponseSchema.safeParse(
      await challengeResponse.json().catch(() => null)
    );
    if (!challengeResult.success)
      throw new Error('The pairing service returned an invalid challenge.');
    const challenge = challengeResult.data;
    if (challenge.workspaceId !== workspaceId || challenge.expiresAt <= Date.now())
      throw new Error('Pairing code is invalid or expired. Request a new code.');
    if (cancelled.aborted) throw cancelled.reason;
    clearTimeout(deadline);
    deadline = setTimeout(
      () => controller.abort(new Error('Pairing code expired. Request a new code.')),
      Math.max(0, challenge.expiresAt - Date.now())
    );
    showCode({ code: challenge.code, expiresAt: challenge.expiresAt });
    const response = await fetch(RUNTIME_URL + '/api/v1/pairing/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challengeId: challenge.challengeId, workspaceId }),
      signal: cancelled,
    });
    if (cancelled.aborted) throw cancelled.reason;
    if (!response.ok)
      throw new Error('Pairing was declined, invalid or expired. Request a new code.');
    const grantResult = PairingTokenResponseSchema.safeParse(
      await response.json().catch(() => null)
    );
    if (!grantResult.success) throw new Error('Runtime returned an invalid pairing grant.');
    const grant = grantResult.data;
    if (
      !grant.ok ||
      !grant.token ||
      !grant.expiresAt ||
      grant.expiresAt <= Date.now() ||
      grant.runtimeId !== identity.runtimeId
    )
      throw new Error('Runtime returned an invalid pairing grant.');
    if (Date.now() >= challenge.expiresAt)
      throw new Error('Pairing code expired. Request a new code.');
    if (cancelled.aborted) throw cancelled.reason;
    if (revision !== sessionRevision) throw new Error('Session changed during runtime pairing.');
    grants.set(workspaceId, {
      token: grant.token,
      expiresAt: grant.expiresAt,
      runtimeId: identity.runtimeId,
    });
  } catch (error) {
    if (cancelled.aborted) throw cancelled.reason || error;
    throw error;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', cancel);
    if (pendingPairings.get(workspaceId) === controller) pendingPairings.delete(workspaceId);
  }
}

export async function fetchRuntime(
  pathOrUrl: string,
  init: RequestInit = {},
  workspaceId?: string
): Promise<Response> {
  const url = new URL(pathOrUrl, `${RUNTIME_URL}/`);
  const headers = new Headers(init.headers);
  const grant = workspaceId ? grants.get(workspaceId) : undefined;
  if (workspaceId) headers.set('X-Workspace-Id', workspaceId);
  if (grant && grant.expiresAt > Date.now() && url.origin === new URL(RUNTIME_URL).origin) {
    headers.set('Authorization', `Bearer ${grant.token}`);
  }
  const response = await fetch(
    url.toString(),
    Array.from(headers).length ? { ...init, headers } : init
  );
  if (response.status === 401 && workspaceId && grant === grants.get(workspaceId)) {
    grants.delete(workspaceId);
  }
  return response;
}
