import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import app from '../src/index.js';
import { DEV_JWT_FALLBACK_SECRET as SECRET } from '../src/middleware/auth.js';
import { inMemoryAgentHistoryService } from '../src/services/agentHistoryService.js';
import { inMemoryProjectService } from '../src/services/projectService.js';
import {
  runtimeBridge,
  RuntimeOfflineError,
  sendRuntimeRpc,
} from '../src/services/runtimeBridge.js';

describe('A runtime serves its own user only', () => {
  let workspaceId: string;
  const headers: Record<string, Record<string, string>> = {};

  beforeEach(async () => {
    inMemoryProjectService.reset();
    inMemoryAgentHistoryService.reset();
    runtimeBridge.reset();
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
    runtimeBridge.reset();
  });

  function connect(userId: string, runtimeId = `rt-${userId}`) {
    const received: string[] = [];
    const socket = {
      close: vi.fn(),
      send(raw: string) {
        const request = JSON.parse(raw);
        received.push(request.method);
        queueMicrotask(() =>
          runtimeBridge.handleIncomingMessage(socket, {
            type: 'rpc.response',
            requestId: request.requestId,
            ok: true,
            result: request.method.startsWith('changeset')
              ? { status: 'accepted' }
              : { branch: userId },
          })
        );
      },
    };
    const cleanup = runtimeBridge.registerConnection({
      runtimeId,
      workspaceId,
      userId,
      expiresAt: Date.now() + 60_000,
      socket,
    });
    return { socket, received, cleanup };
  }
  const status = (user: string) =>
    app.request(`/api/v1/workspaces/${workspaceId}/status`, { headers: headers[user] });

  it('keeps both runtimes when a second member pairs, and routes each request to its sender', async () => {
    const alice = connect('alice');
    const bob = connect('bob');
    expect(alice.socket.close).not.toHaveBeenCalled();

    expect(await (await status('alice')).json()).toEqual({ status: { branch: 'alice' } });
    expect(await (await status('bob')).json()).toEqual({ status: { branch: 'bob' } });
    expect(alice.received).toEqual(['git.status']);
    expect(bob.received).toEqual(['git.status']);
  });

  it('reports offline instead of using another member runtime', async () => {
    const bob = connect('bob');
    expect((await status('alice')).status).toBe(503);
    const commit = await app.request(`/api/v1/workspaces/${workspaceId}/commit`, {
      method: 'POST',
      headers: headers.alice,
      body: JSON.stringify({ message: 'fixture', stageAll: true }),
    });
    expect(commit.status).toBe(503);
    expect(bob.received).toEqual([]);

    const alice = connect('alice');
    alice.cleanup();
    await expect(sendRuntimeRpc(workspaceId, 'alice', 'git.status')).rejects.toBeInstanceOf(
      RuntimeOfflineError
    );
    expect(bob.received).toEqual([]);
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
    const bob = connect('bob');
    expect((await accept()).status).toBe(503);
    expect(bob.received).toEqual([]);
    expect((await inMemoryAgentHistoryService.getChangeSetById(changeSetId))?.status).toBe(
      'pending'
    );

    const alice = connect('alice');
    expect((await accept()).status).toBe(200);
    expect(alice.received).toEqual(['changeset.accept']);
    expect(bob.received).toEqual([]);
  });

  it('still replaces the older runtime when the same user pairs another computer', async () => {
    const first = connect('alice', 'rt-old');
    const second = connect('alice', 'rt-new');
    expect(first.socket.close).toHaveBeenCalledWith(1008, 'Runtime connection replaced');
    expect((await status('alice')).status).toBe(200);
    expect(second.received).toEqual(['git.status']);
  });
});
