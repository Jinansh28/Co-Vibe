import crypto from 'node:crypto';
import { pairingProofPayload, RuntimeWorkspaceIdSchema } from '@co-vibe/protocol';
import type { OperationsClient } from '../server/operationsClient.js';

export interface RuntimeTokenInfo {
  token: string;
  runtimeId: string;
  expiresAt: number;
}

export type RuntimeGrantAccess = 'allowed' | 'revoked' | 'unavailable';
export type CheckRuntimeGrantAccess = () => Promise<RuntimeGrantAccess>;

interface LocalGrant {
  workspaceId: string;
  expiresAt: number;
  checkAccess: CheckRuntimeGrantAccess;
  /** Asks for approvals as the person who paired this browser, and as nobody else. */
  operations?: OperationsClient;
}

export class TokenManager {
  private readonly instanceKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  private readonly runtimeId = crypto.randomUUID();
  private readonly grants = new Map<string, LocalGrant>();

  public getIdentity() {
    const { x, y } = this.instanceKeys.publicKey.export({ format: 'jwk' });
    if (!x || !y) throw new Error('Missing runtime public key');
    const key = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(x, 'base64url'),
      Buffer.from(y, 'base64url'),
    ]);
    return { runtimeId: this.runtimeId, publicKey: key.toString('base64url') };
  }

  public signPairingProof(input: Parameters<typeof pairingProofPayload>[0]): string {
    return crypto
      .sign('sha256', pairingProofPayload(input), {
        key: this.instanceKeys.privateKey,
        dsaEncoding: 'ieee-p1363',
      })
      .toString('base64url');
  }

  public createLocalGrant(
    workspaceId: string,
    expiresAt: number,
    checkAccess: CheckRuntimeGrantAccess,
    operations?: OperationsClient
  ): RuntimeTokenInfo {
    const canonicalId = RuntimeWorkspaceIdSchema.parse(workspaceId);
    for (const [token, grant] of this.grants) {
      if (grant.expiresAt <= Date.now()) this.grants.delete(token);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    this.grants.set(token, {
      workspaceId: canonicalId,
      expiresAt,
      checkAccess,
      operations,
    });
    return { token, runtimeId: this.runtimeId, expiresAt };
  }

  public verifyLocalGrant(token: string): LocalGrant | null {
    const grant = this.grants.get(token);
    if (!grant) return null;
    if (grant.expiresAt <= Date.now()) {
      this.grants.delete(token);
      return null;
    }
    return grant;
  }

  /** Ends the access of the browsers that were paired together with this check. */
  public revokePairing(checkAccess: CheckRuntimeGrantAccess): void {
    for (const [token, grant] of this.grants)
      if (grant.checkAccess === checkAccess) this.grants.delete(token);
  }

  public async authorizeLocalGrant(token: string): Promise<RuntimeGrantAccess> {
    const grant = this.verifyLocalGrant(token);
    if (!grant) return 'revoked';
    try {
      const status = await grant.checkAccess();
      if (status === 'revoked') this.grants.delete(token);
      return this.verifyLocalGrant(token) ? status : 'revoked';
    } catch {
      return this.verifyLocalGrant(token) ? 'unavailable' : 'revoked';
    }
  }
}
