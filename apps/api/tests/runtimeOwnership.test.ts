import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import worker from '../src/index.js';
import { DEV_JWT_FALLBACK_SECRET as SECRET } from '../src/middleware/auth.js';
import { inMemoryAgentHistoryService } from '../src/services/agentHistoryService.js';
import { inMemoryProjectService } from '../src/services/projectService.js';
import { RuntimeOfflineError, sendRuntimeRpc } from '../src/services/runtimeBridge.js';
import { createRuntimeNamespace } from './helpers/runtimeNamespace.js';

describe('A runtime serves its own user only', () => {
  let runtimes: ReturnType<typeof createRuntimeNamespace>;
  const app = {
    request: (path: string, init?: RequestInit) => worker.request(path, init, runtimes.env),
  };
  let workspaceId: string;
  const headers: Record<string, Record<string, string>> = {};

  beforeEach(async () => {
    inMemoryProjectService.reset();
    inMemoryAgentHistoryService.reset();
    runtimes = createRuntimeNamespace();
    const { project } = await inMemoryProjectService.createProject(
      'alice',
      'alice@example.invalid',
      {
        name: 'Shared',
      }
    );
    await inMemoryProjectService.addMember(project.id, 'bob', 'bob@example.invalid', 'editor');
    const created = await inMemoryProjectService.createWorkspace(project.id, 'alice', {
      name: 'Main',
    });
    if (created.status !== 'ok') throw new Error('Workspace fixture failed');
    workspaceId = created.workspace.id;
    const exp = Math.floor(Date.now() / 1000) + 3600;
    for (const sub of ['alice', 'bob']) {
      const token = await sign({ sub, email: `${sub}@example.invalid`, exp }, SECRET, 'HS256');
      headers[sub] = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function connect(userId: string, runtimeId = `rt-${userId}`) {
    const runtime = await runtimes.connect({ workspaceId, userId, runtimeId }, ({ method }) =>
      method.startsWith('changeset') ? { status: 'accepted' } : { branch: userId }
    );
    return { ...runtime, methods: () => runtime.received.map(({ method }) => method) };
  }
  const status = (user: string) =>
    app.request(`/api/v1/workspaces/${workspaceId}/status`, { headers: headers[user] });

  it('keeps both runtimes when a second member pairs, and routes each request to its sender', async () => {
    const alice = await connect('alice');
    const bob = await connect('bob');
    expect(alice.socket.closed).toBeUndefined();

    expect(await (await status('alice')).json()).toEqual({ status: { branch: 'alice' } });
    expect(await (await status('bob')).json()).toEqual({ status: { branch: 'bob' } });
    expect(alice.methods()).toEqual(['git.status']);
    expect(bob.methods()).toEqual(['git.status']);
  });

  it('reports offline instead of using another member runtime', async () => {
    const bob = await connect('bob');
    expect((await status('alice')).status).toBe(503);
    const commit = await app.request(`/api/v1/workspaces/${workspaceId}/commit`, {
      method: 'POST',
      headers: headers.alice,
      body: JSON.stringify({ message: 'fixture', stageAll: true }),
    });
    expect(commit.status).toBe(503);
    expect(bob.methods()).toEqual([]);

    const alice = await connect('alice');
    await alice.disconnect();
    await expect(
      sendRuntimeRpc(runtimes.env, workspaceId, 'alice', 'git.status')
    ).rejects.toBeInstanceOf(RuntimeOfflineError);
    expect(bob.methods()).toEqual([]);
  });

  it('does not let one member accept a changeset onto another member computer', async () => {
    const { taskId, runId } = await inMemoryAgentHistoryService.createTask(workspaceId, 'edit');
    const changeSetId = await inMemoryAgentHistoryService.saveChangeSet(
      taskId,
      runId,
      'diff --git a/a.ts b/a.ts\n',
      ['a.ts']
    );
    const accept = () =>
      app.request(`/api/v1/changesets/${changeSetId}/accept`, {
        method: 'POST',
        headers: headers.alice,
      });
    const bob = await connect('bob');
    expect((await accept()).status).toBe(503);
    expect(bob.methods()).toEqual([]);
    expect((await inMemoryAgentHistoryService.getChangeSetById(changeSetId))?.status).toBe(
      'pending'
    );

    const alice = await connect('alice');
    expect((await accept()).status).toBe(200);
    expect(alice.methods()).toEqual(['changeset.accept']);
    expect(bob.methods()).toEqual([]);
  });

  it('still replaces the older runtime when the same user pairs another computer', async () => {
    const first = await connect('alice', 'rt-old');
    const second = await connect('alice', 'rt-new');
    expect(first.socket.closed).toEqual({ code: 1008, reason: 'Runtime connection replaced' });
    expect((await status('alice')).status).toBe(200);
    expect(second.methods()).toEqual(['git.status']);
  });
});
