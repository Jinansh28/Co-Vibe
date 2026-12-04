import {
  PairingCodeResponseSchema,
  PairingTokenResponseSchema,
  RuntimeIdentitySchema,
} from '@co-vibe/protocol';
import { apiUrl } from './apiConfig.js';

export const RUNTIME_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_RUNTIME_URL) ||
  'http://127.0.0.1:7890';

const grants = new Map<string, { token: string; expiresAt: number }>();
let sessionRevision = 0;

export function clearRuntimeGrants(): void {
  sessionRevision++;
  grants.clear();
}

export async function pairWithRuntime(
  workspaceId: string,
  accessToken: string,
  showCode: (code: string) => void,
  signal: AbortSignal
): Promise<void> {
  const revision = sessionRevision;
  const status = await fetchRuntime('/api/v1/pairing/status', { signal }, workspaceId);
  if (!status.ok) throw new Error('Local runtime unavailable');
  const identity = RuntimeIdentitySchema.parse(await status.json());

  const challengeResponse = await fetch(
    apiUrl(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/runtime/pairing`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(identity),
      signal,
    }
  );
  if (!challengeResponse.ok) {
    throw new Error(
      challengeResponse.status === 403
        ? 'Runtime pairing requires workspace write access'
        : 'Could not request a pairing code'
    );
  }
  const challenge = PairingCodeResponseSchema.parse(await challengeResponse.json());
  if (challenge.workspaceId !== workspaceId || challenge.expiresAt <= Date.now()) {
    throw new Error('Pairing challenge is invalid or expired');
  }
  signal.throwIfAborted();
  showCode(challenge.code);

  const response = await fetch(`${RUNTIME_URL}/api/v1/pairing/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId: challenge.challengeId, workspaceId }),
    signal,
  });
  if (!response.ok) throw new Error('Runtime pairing was declined or expired');
  const grant = PairingTokenResponseSchema.parse(await response.json());
  if (
    !grant.ok ||
    !grant.token ||
    !grant.expiresAt ||
    grant.expiresAt <= Date.now() ||
    grant.runtimeId !== identity.runtimeId
  ) {
    throw new Error('Runtime returned an invalid pairing grant');
  }
  signal.throwIfAborted();
  if (revision !== sessionRevision) throw new Error('Session changed during runtime pairing');
  grants.set(workspaceId, { token: grant.token, expiresAt: grant.expiresAt });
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
