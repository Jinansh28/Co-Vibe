import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AgentRunParamsSchema,
  AgentStatusParamsSchema,
  ChangeSetAcceptBodySchema,
  GitBranchBodySchema,
  GitCloneBodySchema,
  GitCommitBodySchema,
  SafeRepoUrlSchema,
  SavedChangeSetSchema,
  type AgentRunReport,
  type ChangeSetState,
  type OperationResult,
} from '@co-vibe/protocol';
import { GitManager } from '@co-vibe/git';
import { assertWorkspacePath, redactSecrets } from '@co-vibe/security';
import type { DockerManager } from '../docker/DockerManager.js';
import type { ProcessManager } from '../process/ProcessManager.js';
import { TestRunner } from '../process/TestRunner.js';
import {
  applyChangeSetInWorkspace,
  applyingWorkspaces,
  changeSetStateInWorkspace,
  pendingChangeSets,
  pendingProposals,
  validateWorkspaceId,
  resolveWorkspaceRoot,
} from './pairingServer.js';
import { RpcHandlerError, type WorkerClient } from './workerClient.js';
import { cancelRun, isRunActive, reportRun } from './agentRuns.js';
import { reportOperation } from './operationGate.js';
import { readRecord } from './operationJournal.js';

/** Proposals in one answer. A WebSocket message to the Worker must stay well below 1 MiB. */
const MAX_PROPOSALS_LENGTH = 512 * 1024;

export interface RuntimeRpcDependencies {
  dockerManager: DockerManager;
  processManager: ProcessManager;
  resolveWorkspaceRoot?: (workspaceId: string) => string;
}

export function defaultResolveWorkspaceRoot(workspaceId: string): string {
  return resolveWorkspaceRoot(workspaceId);
}

export function registerRuntimeRpcHandlers(
  client: WorkerClient,
  deps: RuntimeRpcDependencies
): void {
  const resolveRoot = deps.resolveWorkspaceRoot ?? defaultResolveWorkspaceRoot;

  const getSafeWsRoot = (workspaceId: string): string => {
    try {
      return resolveRoot(workspaceId);
    } catch (err) {
      throw new RpcHandlerError(
        'INVALID_WORKSPACE_ID',
        err instanceof Error ? err.message : 'Invalid workspace identifier',
        403
      );
    }
  };

  /** Opens the project for Git, after no sandbox can change its settings any more. */
  const openGit = async (workspaceId: string) => {
    const wsRoot = getSafeWsRoot(workspaceId);
    try {
      await deps.dockerManager.protectGitMetadata(validateWorkspaceId(workspaceId), wsRoot);
    } catch (err) {
      const reason = redactSecrets(err instanceof Error ? err.message : String(err));
      throw new RpcHandlerError('SANDBOX_NOT_PROTECTED', `Git was not started: ${reason}`, 503);
    }
    return new GitManager(wsRoot);
  };

  client.registerRpcHandler('git.status', async (_params, req) => {
    const git = await openGit(req.workspaceId);
    try {
      return await git.getStatus();
    } catch (err) {
      throw new RpcHandlerError(
        'GIT_STATUS_FAILED',
        redactSecrets(err instanceof Error ? err.message : String(err)),
        502
      );
    }
  });

  client.registerRpcHandler('git.diff', async (_params, req) => {
    const git = await openGit(req.workspaceId);
    try {
      const diff = await git.getDiff();
      return { diff };
    } catch (err) {
      throw new RpcHandlerError(
        'GIT_DIFF_FAILED',
        redactSecrets(err instanceof Error ? err.message : String(err)),
        502
      );
    }
  });

  client.registerRpcHandler('git.branch', async (params, req) => {
    const parsed = GitBranchBodySchema.safeParse(params);
    if (!parsed.success) {
      throw new RpcHandlerError(
        'INVALID_PARAMS',
        parsed.error.issues[0]?.message || 'Invalid branch name',
        400
      );
    }
    const git = await openGit(req.workspaceId);
    try {
      await git.createBranch(parsed.data.branchName);
      return { branch: parsed.data.branchName };
    } catch (err) {
      throw new RpcHandlerError(
        'GIT_BRANCH_FAILED',
        redactSecrets(err instanceof Error ? err.message : String(err)),
        502
      );
    }
  });

  client.registerRpcHandler('git.commit', async (params, req) => {
    const parsed = GitCommitBodySchema.safeParse(params);
    if (!parsed.success) {
      throw new RpcHandlerError(
        'INVALID_PARAMS',
        parsed.error.issues[0]?.message || 'Invalid commit parameters',
        400
      );
    }
    const git = await openGit(req.workspaceId);
    try {
      await git.commit(parsed.data.message, {
        stageAll: parsed.data.stageAll,
        authorName: typeof params.authorName === 'string' ? params.authorName : undefined,
        authorEmail: typeof params.authorEmail === 'string' ? params.authorEmail : undefined,
      });
      return { message: parsed.data.message };
    } catch (err) {
      throw new RpcHandlerError(
        'GIT_COMMIT_FAILED',
        redactSecrets(err instanceof Error ? err.message : String(err)),
        502
      );
    }
  });

  client.registerRpcHandler('git.clone', async (params, req) => {
    const parsed = GitCloneBodySchema.safeParse({
      repoUrl: params.repoUrl,
      branch: params.branch,
    });
    if (!parsed.success) {
      throw new RpcHandlerError(
        'INVALID_PARAMS',
        parsed.error.issues[0]?.message || 'Invalid repository URL',
        400
      );
    }
    SafeRepoUrlSchema.parse(parsed.data.repoUrl);
    const wsRoot = getSafeWsRoot(req.workspaceId);
    const authToken = typeof params.authToken === 'string' ? params.authToken : undefined;

    try {
      await fs.mkdir(wsRoot, { recursive: true });
      const git = new GitManager(wsRoot);
      await git.clone(parsed.data.repoUrl, {
        branch: parsed.data.branch,
        authToken,
      });
      await openGit(req.workspaceId);
      const activeBranch = await git.getCurrentBranch().catch(() => parsed.data.branch || 'main');
      await fs
        .writeFile(path.join(wsRoot, '.initialized'), new Date().toISOString(), 'utf8')
        .catch(() => {});
      return { repoUrl: parsed.data.repoUrl, branch: activeBranch };
    } catch (err) {
      throw new RpcHandlerError(
        'GIT_CLONE_FAILED',
        redactSecrets(err instanceof Error ? err.message : String(err)),
        502
      );
    }
  });

  client.registerRpcHandler('changeset.accept', async (params, req) => {
    const wsRoot = getSafeWsRoot(req.workspaceId);
    const changeSetId = typeof params.changeSetId === 'string' ? params.changeSetId : '';
    if (!changeSetId) {
      throw new RpcHandlerError('INVALID_PARAMS', 'changeSetId is required', 400);
    }

    const bodyParsed = ChangeSetAcceptBodySchema.safeParse({
      acceptedHunks: params.acceptedHunks,
      expectedBaseRevision: params.expectedBaseRevision,
    });
    if (!bodyParsed.success) {
      throw new RpcHandlerError(
        'INVALID_PARAMS',
        bodyParsed.error.issues[0]?.message || 'Invalid changeset accept parameters',
        400
      );
    }

    const localProposal = pendingChangeSets.get(changeSetId);
    const pending = localProposal?.workspaceRoot === wsRoot ? localProposal : undefined;
    const remote = SavedChangeSetSchema.safeParse(params.changeSet);

    await openGit(req.workspaceId);
    const result = await applyChangeSetInWorkspace(wsRoot, {
      changeSetId,
      acceptedHunks: bodyParsed.data.acceptedHunks,
      expectedBaseRevision: bodyParsed.data.expectedBaseRevision,
      pending,
      remoteChangeSet: remote.data,
    });

    if (result.status === 'unknown') {
      throw new RpcHandlerError(
        'CHANGESET_OUTCOME_UNKNOWN',
        result.message || 'It is not certain whether this change is in the files.',
        409
      );
    }

    if (result.status === 'conflicted') {
      throw new RpcHandlerError('CHANGESET_CONFLICT', result.message || 'Merge conflict', 409);
    }
    if (result.status === 'unavailable') {
      throw new RpcHandlerError(
        'CHANGESET_UNAVAILABLE',
        result.message || 'ChangeSet unavailable',
        404
      );
    }

    return result;
  });

  client.registerRpcHandler('changeset.reject', async (params, req) => {
    const changeSetId = typeof params.changeSetId === 'string' ? params.changeSetId : '';
    if (!changeSetId) {
      throw new RpcHandlerError('INVALID_PARAMS', 'changeSetId is required', 400);
    }
    const wsRoot = getSafeWsRoot(req.workspaceId);
    if (applyingWorkspaces.has(wsRoot))
      throw new RpcHandlerError('CHANGESET_BUSY', 'A changeset is currently being applied.', 409);
    const record = readRecord(wsRoot, 'changes', changeSetId);
    if (record?.state === 'accepted')
      throw new RpcHandlerError(
        'CHANGESET_ALREADY_APPLIED',
        'This change was already applied to the files, so it cannot be rejected.',
        409
      );
    if (record)
      throw new RpcHandlerError(
        'CHANGESET_OUTCOME_UNKNOWN',
        'Applying this change was interrupted, so some files may already have it.',
        409
      );
    if (pendingChangeSets.get(changeSetId)?.workspaceRoot === wsRoot) {
      pendingChangeSets.delete(changeSetId);
    }
    return { status: 'rejected' };
  });

  client.registerRpcHandler('agent.cancel', async (params, req) => {
    const parsed = AgentRunParamsSchema.safeParse(params);
    if (!parsed.success) throw new RpcHandlerError('INVALID_PARAMS', 'runId is required', 400);
    return cancelRun(getSafeWsRoot(req.workspaceId), parsed.data.runId, deps.dockerManager);
  });

  client.registerRpcHandler('agent.status', async (params, req) => {
    const parsed = AgentStatusParamsSchema.safeParse(params);
    if (!parsed.success) throw new RpcHandlerError('INVALID_PARAMS', 'Invalid status request', 400);
    const wsRoot = getSafeWsRoot(req.workspaceId);
    const runs: Record<string, AgentRunReport> = {};
    let room = MAX_PROPOSALS_LENGTH;
    for (const { runId, savedChangeSets } of parsed.data.runs) {
      const report = await reportRun(wsRoot, runId, deps.dockerManager);
      const proposals = [];
      for (const proposal of pendingProposals(wsRoot, runId, savedChangeSets)) {
        const { length } = JSON.stringify(proposal);
        // It could never be sent. It stays available on this computer.
        if (length > MAX_PROPOSALS_LENGTH) continue;
        room -= length;
        if (room < 0) {
          report.more = true;
          break;
        }
        proposals.push(proposal);
      }
      runs[runId] = proposals.length ? { ...report, proposals } : report;
    }
    const changeSets: Record<string, ChangeSetState> = {};
    if (parsed.data.changeSets.length) await openGit(req.workspaceId);
    for (const { changeSetId, ...saved } of parsed.data.changeSets)
      changeSets[changeSetId] = await changeSetStateInWorkspace(wsRoot, changeSetId, saved);
    const operations: Record<string, OperationResult | 'running'> = {};
    for (const operation of parsed.data.operations)
      operations[operation.operationId] = reportOperation(wsRoot, operation, (runId) =>
        isRunActive(wsRoot, runId)
      );
    return { runs, changeSets, operations };
  });

  client.registerRpcHandler('test.run', async (_params, req) => {
    const wsRoot = getSafeWsRoot(req.workspaceId);
    const cleanWsId = validateWorkspaceId(req.workspaceId);
    try {
      await fs.mkdir(wsRoot, { recursive: true });
      const containerId = await deps.dockerManager.ensureWorkspaceContainer(cleanWsId, wsRoot);
      const runner = new TestRunner(deps.processManager);
      return await runner.runTests(containerId, '/workspace');
    } catch (err) {
      throw new RpcHandlerError(
        'TEST_RUN_FAILED',
        redactSecrets(err instanceof Error ? err.message : String(err)),
        502
      );
    }
  });
}
