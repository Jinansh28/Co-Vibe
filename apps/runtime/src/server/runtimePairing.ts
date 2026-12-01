import { createInterface } from 'node:readline/promises';
import {
  RuntimeGrantResponseSchema,
  type PairingVerifyRequest,
  type RuntimeGrant,
} from '@co-vibe/protocol';
import type { TokenManager } from '../auth/tokenManager.js';

export type ApproveRuntimePairing = (
  request: PairingVerifyRequest,
  signal: AbortSignal
) => Promise<RuntimeGrant | null>;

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

export function createRuntimePairing(
  tokenManager: TokenManager,
  workerUrl: URL,
  onGrant: (grant: RuntimeGrant, token: string) => void,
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
        headers: { 'Content-Type': 'application/json' },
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
      onGrant(grant, token);
      return grant;
    } finally {
      awaitingApproval = false;
    }
  };
}
