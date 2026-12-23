import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { sign } from 'hono/jwt';
import worker from '../src/index.js';
import { inMemoryProjectService } from '../src/services/projectService.js';
import { inMemoryAgentHistoryService } from '../src/services/agentHistoryService.js';
import { createRuntimeNamespace } from './helpers/runtimeNamespace.js';

const SECRET = 'dev-secret-key-change-in-prod';

describe('Worker ChangeSet Routes (/api/v1/changesets/:id/*)', () => {
  let runtimes: ReturnType<typeof createRuntimeNamespace>;
  const app = {
    request: (path: string, init?: RequestInit) => worker.request(path, init, runtimes.env),
  };
  let ownerToken: string;
  let viewerToken: string;
  let outsiderToken: string;
  let workspaceId: string;
  let taskId: string;
  let runId: string;
  let changeSetId: string;

  const ownerSub = 'cs-owner-01';
  const viewerSub = 'cs-viewer-02';
  const outsiderSub = 'cs-outsider-03';

  beforeEach(async () => {
    inMemoryProjectService.reset();
    inMemoryAgentHistoryService.reset();
    runtimes = createRuntimeNamespace();

    const { project } = await inMemoryProjectService.createProject(ownerSub, 'owner@co-vibe.dev', {
      name: 'ChangeSet Test Project',
    });
    const wsRes = await inMemoryProjectService.createWorkspace(project.id, ownerSub, {
      name: 'WS 1',
    });
    if (wsRes.status !== 'ok') throw new Error('Failed to create workspace');
    workspaceId = wsRes.workspace.id;

    await inMemoryProjectService.addMember(project.id, viewerSub, 'viewer@co-vibe.dev', 'viewer');

    ({ taskId, runId } = await inMemoryAgentHistoryService.createTask(workspaceId, 'Update file'));
    changeSetId = await inMemoryAgentHistoryService.saveChangeSet(
      taskId,
      runId,
      'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n',
      ['a.ts']
    );

    const exp = Math.floor(Date.now() / 1000) + 3600;
    ownerToken = await sign({ sub: ownerSub, email: 'owner@co-vibe.dev', exp }, SECRET, 'HS256');
    viewerToken = await sign({ sub: viewerSub, email: 'viewer@co-vibe.dev', exp }, SECRET, 'HS256');
    outsiderToken = await sign(
      { sub: outsiderSub, email: 'outsider@co-vibe.dev', exp },
      SECRET,
      'HS256'
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const connect = (respond: Parameters<typeof runtimes.connect>[1]) =>
    runtimes.connect({ workspaceId, userId: ownerSub }, respond);

  it('enforces auth (401), missing changeset (404), and RBAC (403 for outsider & viewer)', async () => {
    const unauth = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
    });
    expect(unauth.status).toBe(401);

    const missing = await app.request('/api/v1/changesets/non-existent-id/accept', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(missing.status).toBe(404);

    const outsider = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    expect(outsider.status).toBe(403);

    const viewer = await app.request(`/api/v1/changesets/${changeSetId}/reject`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(viewer.status).toBe(403);
  });

  it('forwards accept with acceptedHunks to connected runtime and persists accepted status', async () => {
    const receivedParams: any[] = [];
    await connect((request) => {
      receivedParams.push(request);
      return { status: 'accepted', filePath: 'a.ts' };
    });

    const res = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ acceptedHunks: ['a.ts #1 @@ -1 +1 @@'] }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.status).toBe('accepted');
    expect(receivedParams[0].method).toBe('changeset.accept');
    expect(receivedParams[0].params.acceptedHunks).toEqual(['a.ts #1 @@ -1 +1 @@']);

    const updated = await inMemoryAgentHistoryService.getChangeSetById(changeSetId);
    expect(updated?.status).toBe('accepted');
  });

  it('propagates 409 Conflict from runtime and persists conflicted status', async () => {
    await connect(() => {
      throw { code: 'CHANGESET_CONFLICT', message: '3-way merge conflict in a.ts', status: 409 };
    });

    const res = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, any>;
    expect(body.status).toBe('conflicted');

    const updated = await inMemoryAgentHistoryService.getChangeSetById(changeSetId);
    expect(updated?.status).toBe('conflicted');
  });

  it('forwards reject to connected runtime and persists rejected status', async () => {
    const res = await app.request(`/api/v1/changesets/${changeSetId}/reject`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.status).toBe('rejected');

    const updated = await inMemoryAgentHistoryService.getChangeSetById(changeSetId);
    expect(updated?.status).toBe('rejected');
  });

  it.each(['accept', 'reject'])(
    'saves nothing when the connection is lost during %s, because the outcome is unknown',
    async (action) => {
      let received!: () => void;
      const reached = new Promise<void>((resolve) => (received = resolve));
      const runtime = await runtimes.connect({ workspaceId, userId: ownerSub });
      const send = runtime.socket.onSend!;
      runtime.socket.onSend = (data) => {
        send(data);
        received();
      };
      const response = app.request(`/api/v1/changesets/${changeSetId}/${action}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      await reached;
      await runtime.disconnect(1006);
      expect((await response).status).toBe(504);
      expect(await (await response).json()).toMatchObject({
        error: 'Gateway Timeout',
        code: 'RUNTIME_OUTCOME_UNKNOWN',
      });
      // An approval may have changed files, so it stays open. A rejection cannot have.
      const saved = await inMemoryAgentHistoryService.getChangeSetById(changeSetId);
      expect(saved?.status).toBe(action === 'accept' ? 'applying' : 'pending');
      expect(saved?.decidedBy).toBe(action === 'accept' ? ownerSub : undefined);
    }
  );

  it('validates payloads, handles conflicted/rejected/offline accept states, and surfaces runtime failures', async () => {
    const badJson = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: '{invalid',
    });
    expect(badJson.status).toBe(400);

    const badSchema = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ acceptedHunks: 'not-an-array' }),
    });
    expect(badSchema.status).toBe(400);

    const offlineAccept = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(offlineAccept.status).toBe(503);
    expect(await offlineAccept.json()).toEqual({
      error: 'Service Unavailable',
      code: 'RUNTIME_OFFLINE',
      message: 'Workspace runtime is offline',
    });
    expect((await inMemoryAgentHistoryService.getChangeSetById(changeSetId))?.status).toBe(
      'pending'
    );

    const silent = await connect(() => undefined);
    const unconfirmedAccept = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(unconfirmedAccept.status).toBe(502);
    // The answer does not say whether files changed.
    expect((await inMemoryAgentHistoryService.getChangeSetById(changeSetId))?.status).toBe(
      'applying'
    );
    await silent.disconnect();

    // Connected runtime returning conflicted payload object (409)
    const conflicting = await connect(() => ({
      status: 'conflicted',
      message: 'Conflict on line 1',
    }));
    const conflictPayloadRes = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(conflictPayloadRes.status).toBe(409);
    await conflicting.disconnect();

    // Connected runtime returning rejected status on accept (200) and generic 502 error
    let callNum = 0;
    const failing = await connect(() => {
      callNum += 1;
      if (callNum === 1) return { status: 'rejected' };
      throw { code: 'APPLY_FAILED', message: 'Git error', status: 500 };
    });

    const rejectedRes = await app.request(`/api/v1/changesets/${changeSetId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(rejectedRes.status).toBe(200);
    expect(((await rejectedRes.json()) as Record<string, any>).status).toBe('rejected');

    const decide = async (id: string, action: 'accept' | 'reject') => {
      const response = await app.request(`/api/v1/changesets/${id}/${action}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      return { ...((await response.json()) as object), http: response.status };
    };
    const statusOf = async (id: string) =>
      (await inMemoryAgentHistoryService.getChangeSetById(id))?.status;
    // A rejection is final, also for a late approval.
    expect(await decide(changeSetId, 'accept')).toMatchObject({
      http: 409,
      code: 'WRITE_CONFLICT',
    });
    expect(callNum).toBe(1);

    const secondId = await inMemoryAgentHistoryService.saveChangeSet(taskId, runId, 'diff', [
      'b.ts',
    ]);
    expect(await decide(secondId, 'reject')).toMatchObject({ http: 502 });
    expect(await statusOf(secondId)).toBe('pending');
    expect(await decide(secondId, 'accept')).toMatchObject({ http: 502, status: 'applying' });
    expect(await statusOf(secondId)).toBe('applying');
    // Some files may have the change, so it cannot be rejected any more.
    expect(await decide(secondId, 'reject')).toMatchObject({ http: 409 });
    expect(await statusOf(secondId)).toBe('applying');
    await failing.disconnect();
  });
});
