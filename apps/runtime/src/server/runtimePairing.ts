import { createInterface } from 'node:readline/promises';
import {
  RUNTIME_PROTOCOL_HEADER,
  RUNTIME_PROTOCOL_VERSION,
  RuntimeGrantResponseSchema,
  type PairingVerifyRequest,
  type RuntimeGrant,
} from '@co-vibe/protocol';
import type { CheckRuntimeGrantAccess, TokenManager } from '../auth/tokenManager.js';
import {
  createOperationsClient,
  runtimeHeaders,
  type OperationsClient,
} from './operationsClient.js';

export interface PairingApproval {
  grant: RuntimeGrant;
  checkAccess: CheckRuntimeGrantAccess;
  operations?: OperationsClient;
}

export type ApproveRuntimePairing = (
  request: PairingVerifyRequest,
  signal: AbortSignal
) => Promise<PairingApproval | null>;

async function readPairingCode(workspaceId: string, signal: AbortSignal): Promise<string> {
  if (!process.stdin.isTTY) return '';
  const terminal = createInterface({ input: process.stdin, terminal: true });
  process.stdout.write(
    `Pair workspace ${workspaceId}? Enter the browser's 6-digit code, or press Enter to decline: `
  );
  try {
    return await terminal.question('', { signal });
  } finally {
    terminal.close();
    process.stdout.write('\n');
  }
}

/** Asks the Worker whether a grant is still accepted. An outage is never reported as a refusal. */
export async function checkGrantWithWorker(
  workerUrl: URL,
  token: string
): ReturnType<CheckRuntimeGrantAccess> {
  try {
    const validation = await fetch(new URL('/api/v1/runtime/pairing/validate', workerUrl), {
      method: 'POST',
      headers: runtimeHeaders(token),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (validation.status === 204) return 'allowed';
    if (validation.status === 401 || validation.status === 403) return 'revoked';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export function createRuntimePairing(
  tokenManager: TokenManager,
  workerUrl: URL,
  onGrant: (grant: RuntimeGrant, token: string, checkAccess: CheckRuntimeGrantAccess) => void,
  readCode = readPairingCode
): ApproveRuntimePairing {
  let awaitingApproval = false;
  return async (request, signal) => {
    if (awaitingApproval) return null;
    awaitingApproval = true;
    try {
      const code = (await readCode(request.workspaceId, signal)).trim();
      if (!/^\d{6}$/.test(code)) return null;
      const proof = tokenManager.signPairingProof({ ...request, code });
      const response = await fetch(new URL('/api/v1/runtime/pairing/exchange', workerUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [RUNTIME_PROTOCOL_HEADER]: String(RUNTIME_PROTOCOL_VERSION),
        },
        body: JSON.stringify({ ...request, code, proof }),
        redirect: 'error',
        signal,
      });
      if (!response.ok) return null;
      const { grant, token } = RuntimeGrantResponseSchema.parse(await response.json());
      if (
        grant.sub !== tokenManager.getIdentity().runtimeId ||
        grant.workspaceId !== request.workspaceId
      ) {
        return null;
      }
      signal.throwIfAborted();
      const checkAccess = () => checkGrantWithWorker(workerUrl, token);
      onGrant(grant, token, checkAccess);
      return {
        grant,
        checkAccess,
        operations: createOperationsClient(workerUrl, grant, token),
      };
    } finally {
      awaitingApproval = false;
    }
  };
}
