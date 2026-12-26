import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import app from '../src/index.js';
import { inMemoryAgentHistoryService } from '../src/services/agentHistoryService.js';
import {
  inMemoryProjectService,
  MAX_OWNED_PROJECTS,
  MAX_OWNED_WORKSPACES,
  SupabaseProjectService,
} from '../src/services/projectService.js';
import { MAX_BODY_BYTES, ROOM_RECORD_PATH } from '../src/services/recordBudget.js';

const SECRET = 'dev-secret-key-change-in-prod';
let token: string;

beforeEach(async () => {
  inMemoryProjectService.reset();
  inMemoryAgentHistoryService.reset();
  token = await sign({ sub: 'alice', email: 'alice@test.dev' }, SECRET, 'HS256');
});

const post = (path: string, body: unknown, env?: object) =>
  app.request(
    `/api/v1${path}`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    env
  );

async function workspace() {
  const { project } = await (await post('/projects', { name: 'Fixture' })).json<any>();
  const created = await post(`/projects/${project.id}/workspaces`, { name: 'Main' });
  return { projectId: project.id, id: (await created.json<any>()).workspace.id };
}

describe('usage limits', () => {
  it('lets one person own a limited number of projects, and join others', async () => {
    for (let i = 0; i < MAX_OWNED_PROJECTS; i++)
      expect((await post('/projects', { name: `Project ${i}` })).status).toBe(201);
    const refused = await post('/projects', { name: 'One more' });
    expect(refused.status).toBe(409);
    expect((await refused.json<any>()).message).toContain(`up to ${MAX_OWNED_PROJECTS} projects`);

    const other = await inMemoryProjectService.createProject('bob', 'bob@test.dev', {
      name: 'Of Bob',
    });
    expect((await post('/projects/join', { joinCode: other.project.joinCode })).status).toBe(201);
  });

  it('limits the workspaces of one owner, but still opens the existing one', async () => {
    const { projectId, id } = await workspace();
    await workspace();
    const path = `/projects/${projectId}/workspaces`;
    for (let i = 2; i < MAX_OWNED_WORKSPACES; i++)
      expect((await post(path, { name: 'More' })).status).toBe(201);
    expect((await post(path, { name: 'Too many' })).status).toBe(409);
    const opened = await post(path, { name: 'Main', onlyIfNone: true });
    expect(opened.status).toBe(200);
    expect((await opened.json<any>()).workspace.id).toBe(id);
  });

  it('removes the project again when the database already holds as many as allowed', async () => {
    const removed = vi.fn().mockResolvedValue({ error: null });
    const row = { id: 'new-project', owner_id: 'user-1', name: 'Too many' };
    const answers: Record<string, any> = {
      users: { maybeSingle: async () => ({ data: { id: 'user-1' }, error: null }) },
      projects: {
        single: async () => ({ data: row, error: null, status: 201 }),
        delete: () => ({ eq: removed }),
        then: (done: (value: unknown) => void) =>
          done({ data: Array.from({ length: MAX_OWNED_PROJECTS + 1 }, () => row), error: null }),
      },
      project_members: { single: async () => ({ data: { id: 'm' }, error: null, status: 201 }) },
    };
    const client = {
      from: (table: string) => {
        const query: any = { ...answers[table] };
        for (const step of ['select', 'eq', 'insert']) query[step] = () => query;
        return query;
      },
    };
    const service = new SupabaseProjectService(client as never);
    await expect(
      service.createProject('alice', 'alice@test.dev', { name: 'Too many' })
    ).rejects.toMatchObject({ outcome: 'limit', status: 409 });
    expect(removed).toHaveBeenCalledOnce();
  });

  it('does not read a request that is too large', async () => {
    const { id } = await workspace();
    const answer = await post(`/workspaces/${id}/agent/tasks`, {
      prompt: 'x'.repeat(MAX_BODY_BYTES),
    });
    expect(answer.status).toBe(413);
    expect(await inMemoryAgentHistoryService.listWorkspaceTasks(id)).toEqual([]);
  });

  it('asks the room before a record is saved, but never for the end of a run', async () => {
    const { id } = await workspace();
    let status = 204;
    const asked: Array<{ path: string; bytes: number }> = [];
    const room = {
      fetch: async (request: Request) => {
        const { bytes } = await request.json<{ bytes: number }>();
        asked.push({ path: new URL(request.url).pathname, bytes });
        if (!status) throw new Error('no answer');
        return new Response(null, { status });
      },
    };
    const env = { WORKSPACE_ROOM: { idFromName: (name: string) => name, get: () => room } };
    const task = () => post(`/workspaces/${id}/agent/tasks`, { prompt: 'Fix it' }, env);

    const created = await task();
    expect(created.status).toBe(201);
    const { taskId, runId } = await created.json<any>();
    expect(asked).toEqual([{ path: ROOM_RECORD_PATH, bytes: expect.any(Number) }]);

    status = 429;
    const refused = await task();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'DAILY_LIMIT' });
    const patch = { patch: 'x', changedFiles: [] };
    const run = `/agent/tasks/${taskId}/runs/${runId}`;
    expect((await post(`${run}/changeset`, patch, env)).status).toBe(429);
    expect((await post(`${run}/progress`, { message: 'x' }, env)).status).toBe(429);
    expect(await inMemoryAgentHistoryService.listWorkspaceTasks(id)).toHaveLength(1);

    const ended = await app.request(
      `/api/v1/agent/tasks/${taskId}/status`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'failed', runId }),
      },
      env
    );
    expect(ended.status).toBe(200);

    // The limit is no permission check, so a silent room does not stop the work.
    status = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await task()).status).toBe(201);
  });
});
