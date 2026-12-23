import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RuntimeRpcRequest } from '@co-vibe/protocol';
import {
  registerRuntimeRpcHandlers,
  defaultResolveWorkspaceRoot,
} from '../src/server/runtimeRpcHandlers.js';
import { pendingChangeSets } from '../src/server/pairingServer.js';
import { DockerManager } from '../src/docker/DockerManager.js';
import { ProcessManager } from '../src/process/ProcessManager.js';
import type { RpcHandler, WorkerClient } from '../src/server/workerClient.js';

const execFileAsync = promisify(execFile);

describe('registerRuntimeRpcHandlers', { timeout: 30000 }, () => {
  let handlers: Map<string, RpcHandler>;
  let fakeClient: WorkerClient;
  let tmpBase: string;
  let tmpRoot: string;

  const invoke = async (method: string, params: Record<string, unknown> = {}, wsId = 'ws-rpc') => {
    const handler = handlers.get(method);
    if (!handler) throw new Error(`Missing handler for ${method}`);
    const req: RuntimeRpcRequest = {
      type: 'rpc.request',
      requestId: `req-${method}`,
      method: method as RuntimeRpcRequest['method'],
      workspaceId: wsId,
      params,
    };
    return handler(params, req);
  };

  beforeEach(async () => {
    handlers = new Map<string, RpcHandler>();
    fakeClient = {
      registerRpcHandler: (method: string, handler: RpcHandler) => {
        handlers.set(method, handler);
      },
    } as unknown as WorkerClient;

    // The journal is kept beside the workspace, so the workspace gets a parent of its own.
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'rt-handlers-'));
    tmpRoot = path.join(tmpBase, 'ws-rpc');
    await fs.mkdir(tmpRoot);
    await execFileAsync('git', ['init'], { cwd: tmpRoot });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: tmpRoot });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpRoot });
    await fs.writeFile(path.join(tmpRoot, 'index.ts'), 'export const a = 1;\n');
    await execFileAsync('git', ['add', '.'], { cwd: tmpRoot });
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: tmpRoot });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {});
  });

  it('resolves default workspace root safely and rejects invalid workspace ids', () => {
    const resolved = defaultResolveWorkspaceRoot('ws-valid-1');
    expect(resolved).toContain(path.join('.workspaces', 'ws-valid-1'));
    expect(() => defaultResolveWorkspaceRoot('../escape')).toThrow();
  });

  it('executes git.status, git.diff, git.branch, and git.commit handlers with validation', async () => {
    const dockerManager = new DockerManager();
    const processManager = new ProcessManager(dockerManager);

    registerRuntimeRpcHandlers(fakeClient, {
      dockerManager,
      processManager,
      resolveWorkspaceRoot: (wsId) => {
        if (wsId.includes('..')) throw new Error('Invalid workspace id');
        return tmpRoot;
      },
    });

    await expect(invoke('git.status', {}, '../bad')).rejects.toMatchObject({
      code: 'INVALID_WORKSPACE_ID',
      status: 403,
    });

    await fs.writeFile(path.join(tmpRoot, 'index.ts'), 'export const a = 2;\n');
    const status = (await invoke('git.status')) as { modified: string[] };
    expect(status.modified).toContain('index.ts');

    const diffRes = (await invoke('git.diff')) as { diff: string };
    expect(diffRes.diff).toContain('export const a = 2;');

    await expect(invoke('git.branch', { branchName: '--bad-branch' })).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
      status: 400,
    });
    const branchRes = await invoke('git.branch', { branchName: 'feat/rpc-test' });
    expect(branchRes).toEqual({ branch: 'feat/rpc-test' });

    await expect(invoke('git.commit', { message: '' })).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
      status: 400,
    });
    const commitRes = await invoke('git.commit', {
      message: 'feat: update index',
      stageAll: true,
      authorName: 'Tester',
      authorEmail: 'tester@co-vibe.dev',
    });
    expect(commitRes).toEqual({ message: 'feat: update index' });
  });

  it('validates git.clone, changeset.accept, changeset.reject, and test.run handlers', async () => {
    const dockerManager = new DockerManager();
    vi.spyOn(dockerManager, 'ensureWorkspaceContainer').mockResolvedValue('mock-cont-id');
    const processManager = new ProcessManager(dockerManager);
    vi.spyOn(processManager, 'execCommand').mockImplementation(async (_cid, cmd) => {
      if (cmd[0] === 'cat') {
        return {
          processId: 'p1',
          stdout: JSON.stringify({ devDependencies: { vitest: '^2.0.0' } }),
          stderr: '',
          exitCode: 0,
        };
      }
      return {
        processId: 'p2',
        stdout: JSON.stringify({ testResults: [] }),
        stderr: '',
        exitCode: 0,
      };
    });

    registerRuntimeRpcHandlers(fakeClient, {
      dockerManager,
      processManager,
      resolveWorkspaceRoot: () => tmpRoot,
    });

    await expect(invoke('git.clone', { repoUrl: 'file:///etc/passwd' })).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
      status: 400,
    });

    await expect(
      invoke('git.clone', { repoUrl: 'https://127.0.0.1:9999/org/nonexistent-repo.git' })
    ).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
      status: 400,
    });

    await expect(invoke('changeset.accept', {})).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
      status: 400,
    });

    await expect(invoke('changeset.accept', { changeSetId: 'missing' })).rejects.toMatchObject({
      code: 'CHANGESET_UNAVAILABLE',
      status: 404,
    });

    const csId = `cs-rpc-${Date.now()}`;
    pendingChangeSets.set(csId, {
      id: csId,
      filePath: 'new-file.ts',
      originalContent: '',
      modifiedContent: 'export const created = true;\n',
      workspaceRoot: tmpRoot,
      createdAt: Date.now(),
    });

    const acceptRes = (await invoke('changeset.accept', {
      changeSetId: csId,
    })) as { status: string; filePath?: string };
    expect(acceptRes.status).toBe('accepted');

    await expect(invoke('changeset.reject', {})).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
      status: 400,
    });
    const rejectRes = await invoke('changeset.reject', { changeSetId: 'cs-other' });
    expect(rejectRes).toEqual({ status: 'rejected' });

    const testRes = (await invoke('test.run')) as { passed: boolean };
    expect(testRes.passed).toBe(true);

    // Empty acceptedHunks cleanly rejects; conflicting remote patch rejects with 409
    const rejectedEmptyRes = await invoke('changeset.accept', {
      changeSetId: 'cs-empty-hunks',
      acceptedHunks: [],
      changeSet: { id: 'cs-empty-hunks', taskId: 't1', baseRevision: 'HEAD', patch: 'diff' },
    });
    expect(rejectedEmptyRes).toMatchObject({ status: 'rejected' });

    const conflictingPatch = [
      'diff --git a/index.ts b/index.ts',
      '--- a/index.ts',
      '+++ b/index.ts',
      '@@ -1 +1 @@',
      '-export const a = 999;',
      '+export const a = 3;',
      '',
    ].join('\n');
    await expect(
      invoke('changeset.accept', {
        changeSetId: 'cs-conflict-remote',
        changeSet: {
          id: 'cs-conflict-remote',
          taskId: 't1',
          baseRevision: 'HEAD',
          patch: conflictingPatch,
          changedFiles: ['index.ts'],
        },
      })
    ).rejects.toMatchObject({ status: 409 });

    vi.spyOn(dockerManager, 'ensureWorkspaceContainer').mockRejectedValueOnce(
      new Error('Docker daemon unreachable ghp_secretToken123')
    );
    await expect(invoke('test.run')).rejects.toMatchObject({
      code: 'TEST_RUN_FAILED',
      status: 502,
    });
  });
});
