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

const REFUSALS: Record<string, string> = {
  no_code: 'No 6-digit code was entered.',
  cancelled: 'The browser ended the request, or the code was not entered in time.',
  worker_unreachable: 'The Worker could not be reached.',
  worker_401: 'The Worker did not accept the code. It may be wrong, used or expired.',
  worker_403: 'This account may not write in the workspace.',
  worker_426: 'This runtime is too old. Update it.',
  grant_expired: "The grant is already expired. Check this computer's clock.",
};

/** The reason is a fixed word with a number at most, so it never holds a code, token or identity. */
function logRefusal(reason: string): void {
  // Repeated requests must not fill the terminal while somebody types a code.
  if (reason === 'busy') return;
  const behind = /^clock_behind_(\d+)s$/.exec(reason)?.[1];
  const text = behind
    ? `This computer's clock is ${behind} seconds behind the Worker. Synchronize it and pair again.`
    : (REFUSALS[reason] ?? 'The Worker gave no usable grant.');
  console.error(`Pairing failed (${reason}): ${text}`);
}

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
  readCode = readPairingCode,
  onRefused: (reason: string) => void = logRefusal
): ApproveRuntimePairing {
  let awaitingApproval = false;
  return async (request, signal) => {
    const refuse = (reason: string) => {
      onRefused(signal.aborted ? 'cancelled' : reason);
      return null;
    };
    if (awaitingApproval) return refuse('busy');
    awaitingApproval = true;
    try {
      const code = (await readCode(request.workspaceId, signal).catch(() => '')).trim();
      if (signal.aborted || !/^\d{6}$/.test(code)) return refuse('no_code');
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
      }).catch(() => null);
      if (!response) return refuse('worker_unreachable');
      if (!response.ok) return refuse(`worker_${response.status}`);
      const answer = RuntimeGrantResponseSchema.safeParse(await response.json().catch(() => null));
      if (!answer.success) {
        const times = answer.error.issues.find((issue) => issue.code === 'custom');
        return refuse(times?.message ?? 'grant_invalid');
      }
      const { grant, token } = answer.data;
      if (grant.sub !== tokenManager.getIdentity().runtimeId) {
        return refuse('grant_for_another_runtime');
      }
      if (grant.workspaceId !== request.workspaceId) return refuse('grant_for_another_workspace');
      if (signal.aborted) return refuse('cancelled');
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
