import { describe, it, expect, beforeEach } from 'vitest';
import { sign } from 'hono/jwt';
import app from '../src/index.js';
import { firstWorkspaceId } from '../src/services/firstWorkspace.js';
import { inMemoryProjectService } from '../src/services/projectService.js';

const SECRET = 'dev-secret-key-change-in-prod';

describe('Worker Workspace Routes (/api/v1/projects/:id/workspaces)', () => {
  let ownerToken: string;
  let viewerToken: string;
  let outsiderToken: string;
  let projectId: string;

  const ownerSub = 'ws-owner-01';
  const viewerSub = 'ws-viewer-02';
  const outsiderSub = 'ws-outsider-03';

  beforeEach(async () => {
    inMemoryProjectService.reset();

    const { project } = await inMemoryProjectService.createProject(ownerSub, 'owner@co-vibe.dev', {
      name: 'Workspace Test Project',
    });
    projectId = project.id;
    await inMemoryProjectService.addMember(projectId, viewerSub, 'viewer@co-vibe.dev', 'viewer');

    const exp = Math.floor(Date.now() / 1000) + 3600;
    ownerToken = await sign({ sub: ownerSub, email: 'owner@co-vibe.dev', exp }, SECRET, 'HS256');
    viewerToken = await sign({ sub: viewerSub, email: 'viewer@co-vibe.dev', exp }, SECRET, 'HS256');
    outsiderToken = await sign(
      { sub: outsiderSub, email: 'outsider@co-vibe.dev', exp },
      SECRET,
      'HS256'
    );
  });

  it('validates payloads, UUIDs, existence, and RBAC on POST /api/v1/projects/:id/workspaces', async () => {
    const badJson = await app.request(`/api/v1/projects/${projectId}/workspaces`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: '{not-json',
    });
    expect(badJson.status).toBe(400);

    const badSchema = await app.request(`/api/v1/projects/${projectId}/workspaces`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '' }),
    });
    expect(badSchema.status).toBe(400);

    const invalidUuid = await app.request('/api/v1/projects/invalid-uuid!/workspaces', {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Main' }),
    });
    expect(invalidUuid.status).toBe(400);

    const missingProject = await app.request(
      '/api/v1/projects/00000000-0000-4000-8000-000000000000/workspaces',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Main' }),
      }
    );
    expect(missingProject.status).toBe(404);

    const viewerRes = await app.request(`/api/v1/projects/${projectId}/workspaces`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ViewerWS' }),
    });
    expect(viewerRes.status).toBe(403);

    const createdRes = await app.request(`/api/v1/projects/${projectId}/workspaces`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Dev Env', activeBranch: 'main' }),
    });
    expect(createdRes.status).toBe(201);
    const createdBody = (await createdRes.json()) as { workspace: { name: string } };
    expect(createdBody.workspace.name).toBe('Dev Env');
  });

  it('answers a first visit with the workspace that exists, and says whether it is new (BUG-049)', async () => {
    const visit = async (body: object) => {
      const response = await app.request(`/api/v1/projects/${projectId}/workspaces`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const { workspace } = (await response.json()) as { workspace?: { id: string } };
      return [response.status, workspace?.id];
    };
    const first = firstWorkspaceId(projectId);
    expect(await visit({ name: 'Main', onlyIfNone: true })).toEqual([201, first]);
    expect(await visit({ name: 'Main', onlyIfNone: true })).toEqual([200, first]);
    expect((await visit({ name: 'Main', onlyIfNone: 'yes' }))[0]).toBe(400);
    const [status, further] = await visit({ name: 'Another' });
    expect(status).toBe(201);
    expect(further).not.toBe(first);
  });

  it('calculates the ID of the first workspace as a standard UUID version 5', () => {
    // Python: uuid.uuid5(uuid.UUID('2222…'), 'first-workspace'). Changing it would let projects
    // whose first workspace is being created get a second one.
    expect(firstWorkspaceId('22222222-2222-4222-8222-222222222222')).toBe(
      'b165127d-2242-5995-a1e8-2b62c8149ba9'
    );
  });

  it('enforces UUID, existence, and RBAC on GET /api/v1/projects/:id/workspaces', async () => {
    const invalidUuid = await app.request('/api/v1/projects/bad-id/workspaces', {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(invalidUuid.status).toBe(400);

    const notFound = await app.request(
      '/api/v1/projects/00000000-0000-4000-8000-000000000000/workspaces',
      {
        headers: { Authorization: `Bearer ${ownerToken}` },
      }
    );
    expect(notFound.status).toBe(404);

    const forbidden = await app.request(`/api/v1/projects/${projectId}/workspaces`, {
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    expect(forbidden.status).toBe(403);

    const listRes = await app.request(`/api/v1/projects/${projectId}/workspaces`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(listRes.status).toBe(200);
    const body = (await listRes.json()) as { workspaces: unknown[] };
    expect(Array.isArray(body.workspaces)).toBe(true);
  });
});
