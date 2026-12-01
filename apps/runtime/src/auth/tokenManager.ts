import crypto from 'node:crypto';
import { pairingProofPayload, RuntimeWorkspaceIdSchema } from '@co-vibe/protocol';

export interface RuntimeTokenInfo {
  token: string;
  runtimeId: string;
  expiresAt: number;
}

interface LocalGrant {
  workspaceId: string;
  expiresAt: number;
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

  public createLocalGrant(workspaceId: string, expiresAt: number): RuntimeTokenInfo {
    RuntimeWorkspaceIdSchema.parse(workspaceId);
    for (const [token, grant] of this.grants) {
      if (grant.expiresAt <= Date.now()) this.grants.delete(token);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    this.grants.set(token, { workspaceId, expiresAt });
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
}
