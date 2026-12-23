import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import { PairingCodeResponseSchema, RuntimeGrantResponseSchema } from '@co-vibe/protocol';
import { TokenManager } from '../../runtime/src/auth/tokenManager.js';
import { createRuntimePairing } from '../../runtime/src/server/runtimePairing.js';
import app from '../src/index.js';
import { WorkspaceRoom } from '../src/durable-objects/WorkspaceRoom.js';
import { DEV_JWT_FALLBACK_SECRET, type Env } from '../src/middleware/auth.js';
import { inMemoryProjectService } from '../src/services/projectService.js';

describe('Runtime pairing Worker and daemon exchange', () => {
  let workspaceId: string;
  let otherWorkspaceId: string;
  let manager: TokenManager;
  let env: Env['Bindings'];
  const worker = 'https://worker.test';

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    inMemoryProjectService.reset();
    const { project } = await inMemoryProjectService.createProject('owner', 'owner@example.test', {
      name: 'Workspace pairing',
    });
    await inMemoryProjectService.addMember(project.id, 'editor', 'editor@example.test', 'editor');
    await inMemoryProjectService.addMember(project.id, 'viewer', 'viewer@example.test', 'viewer');
    const workspace = await inMemoryProjectService.createWorkspace(project.id, 'owner', {
      name: 'Pair',
    });
    const other = await inMemoryProjectService.createWorkspace(project.id, 'owner', {
      name: 'Other',
    });
    if (workspace.status !== 'ok' || other.status !== 'ok')
      throw new Error('Could not create fixtures');
    workspaceId = workspace.workspace.id;
    otherWorkspaceId = other.workspace.id;
    manager = new TokenManager();

    const rooms = new Map<string, WorkspaceRoom>();
    env = {
      WORKSPACE_ROOM: {
        idFromName: (id: string) => id,
        get: (id: string) => {
          let room = rooms.get(id);
          if (!room) {
            const storage = new Map<string, unknown>();
            room = new WorkspaceRoom(
              {
                blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(),
                storage: {
                  get: async (key: string) => storage.get(key),
                  put: async (key: string, value: unknown) => {
                    storage.set(key, value);
                  },
                  delete: async (key: string) => storage.delete(key),
                  list: async ({ prefix }: { prefix: string }) =>
                    new Map(Array.from(storage).filter(([key]) => key.startsWith(prefix))),
                },
              } as unknown as DurableObjectState,
              {}
            );
            rooms.set(id, room);
          }
          return room;
        },
      } as unknown as DurableObjectNamespace,
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function issue(user?: string) {
    const token = user && (await sign({ sub: user }, DEV_JWT_FALLBACK_SECRET, 'HS256'));
    return app.request(
      `/api/v1/workspaces/${workspaceId}/runtime/pairing`,
      {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: JSON.stringify(manager.getIdentity()),
      },
      env
    );
  }

  async function redeem(
    challenge: { challengeId: string; workspaceId: string; code: string },
    instance = manager
  ) {
    return app.request(
      '/api/v1/runtime/pairing/exchange',
      {
        method: 'POST',
        headers: { 'X-CoVibe-Runtime-Protocol': '2' },
        body: JSON.stringify({ ...challenge, proof: instance.signPairingProof(challenge) }),
      },
      env
    );
  }

  it('requires an authenticated owner/editor and deliberate daemon entry to issue a Worker credential', async () => {
    expect((await issue()).status).toBe(401);
    expect((await issue('outsider')).status).toBe(403);
    expect((await issue('viewer')).status).toBe(403);
    expect((await issue('owner')).status).toBe(200);
    const issued = await issue('editor');
    expect(issued.status).toBe(200);
    const challenge = PairingCodeResponseSchema.parse(await issued.json());
    const request = { workspaceId: challenge.workspaceId, challengeId: challenge.challengeId };
    const onGrant = vi.fn();
    let userInput = '';
    const fetchWorker = vi.fn((url: URL, init: RequestInit) => app.request(url, init, env));
    vi.stubGlobal('fetch', fetchWorker);
    const approve = createRuntimePairing(manager, new URL(worker), onGrant, async () => userInput);
    expect(await approve(request, new AbortController().signal)).toBeNull();
    expect(fetchWorker).not.toHaveBeenCalled();
    expect(onGrant).not.toHaveBeenCalled();

    userInput = challenge.code;
    const grant = await approve(request, new AbortController().signal);
    expect(grant?.grant).toMatchObject({
      sub: manager.getIdentity().runtimeId,
      userId: 'editor',
      workspaceId,
      role: 'runtime',
    });
    expect(onGrant).toHaveBeenCalledOnce();
    const [claims, token] = onGrant.mock.calls[0];
    expect(claims).toEqual(grant?.grant);
    expect(await grant?.checkAccess()).toBe('allowed');
    const registration = await app.request(
      '/ws/runtime',
      {
        headers: { Authorization: `Bearer ${token}` },
      },
      env
    );
    expect(registration.status).toBe(200);
    expect(await registration.json()).toMatchObject({ workspaceId, runtimeId: claims.sub });
    expect((await redeem(challenge)).status).toBe(401);
    const lookup = vi.spyOn(inMemoryProjectService, 'checkWorkspaceMembership');
    try {
      lookup.mockRejectedValueOnce(new Error('fixture service outage'));
      expect(await grant?.checkAccess()).toBe('unavailable');
      lookup.mockResolvedValue({ status: 'forbidden' });
      expect(await grant?.checkAccess()).toBe('revoked');
      expect(
        (await app.request('/ws/runtime', { headers: { Authorization: `Bearer ${token}` } }, env))
          .status
      ).toBe(403);
    } finally {
      lookup.mockRestore();
    }
  });

  it('rejects missing, mismatched, wrong-key, wrong-code and expired challenges', async () => {
    expect(
      (
        await app.request(
          '/api/v1/runtime/pairing/exchange',
          { method: 'POST', headers: { 'X-CoVibe-Runtime-Protocol': '2' }, body: '{}' },
          env
        )
      ).status
    ).toBe(400);
    const challenge = PairingCodeResponseSchema.parse(await (await issue('editor')).json());
    expect((await redeem({ ...challenge, workspaceId: otherWorkspaceId })).status).toBe(401);
    expect((await redeem(challenge, new TokenManager())).status).toBe(401);
    const result = await redeem(challenge);
    expect(result.status).toBe(200);
    expect(RuntimeGrantResponseSchema.parse(await result.json()).grant.workspaceId).toBe(
      workspaceId
    );

    const next = PairingCodeResponseSchema.parse(await (await issue('editor')).json());
    const wrongCode = next.code === '000000' ? '000001' : '000000';
    expect((await redeem({ ...next, code: wrongCode })).status).toBe(401);
    expect((await redeem(next)).status).toBe(401);

    const expired = PairingCodeResponseSchema.parse(await (await issue('editor')).json());
    vi.setSystemTime(expired.expiresAt);
    expect((await redeem(expired)).status).toBe(401);
  });
});
