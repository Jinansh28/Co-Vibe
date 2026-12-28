import http from 'node:http';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ChangeSetAcceptBodySchema,
  PairingVerifySchema,
  RuntimeWorkspaceIdSchema,
  normalizeWorkspaceId,
  toolPolicy,
  type AgentTaskProgressPayload,
  type ChangeSetState,
  type SavedChangeSet,
} from '@co-vibe/protocol';
import { TokenManager } from '../auth/tokenManager.js';
import type { ApproveRuntimePairing } from './runtimePairing.js';
import { DockerManager } from '../docker/DockerManager.js';
import { ProcessManager } from '../process/ProcessManager.js';
import { TestRunner, testCommandFor } from '../process/TestRunner.js';
import {
  assertWorkspacePath,
  assertModelWorkspacePath,
  isSensitiveWorkspacePath,
  redactSecrets,
  validateCommandPolicy,
} from '@co-vibe/security';
import { GitWorktreeManager, extractPatchHunkIds, runHostGit } from '@co-vibe/git';
import {
  AgentOrchestrator,
  AgentStateMachine,
  ChangeSetManager,
  ToolRegistry,
  createFilesystemTools,
  createShellTools,
  createAIProvider,
  type ShellCommandExecutor,
  type TestResult,
} from '@co-vibe/agent';
import { ContextRetriever } from '@co-vibe/context';
import { AgentRun, cancelRun, isolationKey, removeWorktree, worktreePathOf } from './agentRuns.js';
import { readRecord, removeRecord, writeRecord, type ChangeRecord } from './operationJournal.js';
import {
  OperationGate,
  OperationNotRun,
  OperationStopped,
  OperationUnresolved,
  type OperationRequest,
} from './operationGate.js';
import type { OperationsClient } from './operationsClient.js';
import { snapshotsOf } from './snapshots.js';

const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

export function getAllowedOrigins(): string[] {
  const raw = process.env.RUNTIME_ALLOWED_ORIGINS || process.env.ALLOWED_ORIGINS;
  const configured = raw
    ? raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  return configured.length > 0 ? configured : [...DEFAULT_ALLOWED_ORIGINS];
}

export interface PairingServerDependencies {
  dockerManager?: DockerManager;
  processManager?: ProcessManager;
  approvePairing?: ApproveRuntimePairing;
}

export interface PendingChangeSet {
  id: string;
  runId?: string;
  filePath: string;
  originalContent: string;
  originalExists?: boolean;
  modifiedContent: string;
  workspaceRoot: string;
  baseRevision?: string;
  patch?: string;
  changedFiles?: string[];
  hunks?: string[];
  createdAt: number;
}

function protectedReviewContent(filePath: string, original: string, proposed: string) {
  return (
    isSensitiveWorkspacePath(filePath) ||
    redactSecrets(original) !== original ||
    redactSecrets(proposed) !== proposed
  );
}

export const pendingChangeSets = new Map<string, PendingChangeSet>();
/** The change that is being applied in each workspace. Only one at a time. */
export const applyingWorkspaces = new Map<
  string,
  { changeSetId: string; result: Promise<ApplyResult> }
>();
const activeFileWrites = new Map<string, number>();

/** `unknown` means that some files may have changed. Every other status is certain. */
export interface ApplyResult {
  status: 'accepted' | 'rejected' | 'conflicted' | 'unavailable' | 'unknown';
  filePath?: string;
  message?: string;
}

const OUTCOME_UNKNOWN =
  'Applying this change was interrupted, and its files match neither the state before it nor the state after it. Restore or complete them, then check again.';

function isProtectedProposal(proposal: SavedChangeSet): boolean {
  const { patch, filePath, originalContent = '', modifiedContent = '' } = proposal;
  const files = [filePath, ...(proposal.changedFiles ?? [])].filter((name) => name !== undefined);
  const patchedText = (patch ?? '')
    .split('\n')
    .filter((line) => /^[-+ ]/.test(line) && !/^(---|\+\+\+) /.test(line))
    .map((line) => line.slice(1))
    .join('\n');
  return (
    files.some((name) => isSensitiveWorkspacePath(name)) ||
    [originalContent, modifiedContent, patchedText].some((text) => redactSecrets(text) !== text)
  );
}

async function readWorkspaceFile(workspaceRoot: string, filePath: string) {
  const safePath = assertWorkspacePath(workspaceRoot, filePath);
  try {
    return { safePath, exists: true, content: await fs.readFile(safePath, 'utf8') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { safePath, exists: false, content: '' };
  }
}

/** Compares the files with a change whose application was interrupted. Changes nothing. */
async function inspectProposal(
  workspaceRoot: string,
  proposal: SavedChangeSet | undefined,
  acceptedHunks?: string[]
): Promise<'applied' | 'absent' | 'unclear'> {
  if (proposal?.patch?.trim())
    return new ChangeSetManager(workspaceRoot).inspectPatch(proposal.patch, acceptedHunks);
  if (!proposal?.filePath || proposal.modifiedContent === undefined) return 'unclear';
  const { exists, content } = await readWorkspaceFile(workspaceRoot, proposal.filePath);
  if (exists && content === proposal.modifiedContent) return 'applied';
  return content === proposal.originalContent && exists === (proposal.originalExists ?? exists)
    ? 'absent'
    : 'unclear';
}

/** What this computer knows about a change. It settles an interrupted one if the files tell. */
export async function changeSetStateInWorkspace(
  workspaceRoot: string,
  changeSetId: string,
  remote?: SavedChangeSet
): Promise<ChangeSetState> {
  const isApplying = () => applyingWorkspaces.get(workspaceRoot)?.changeSetId === changeSetId;
  const read = () => readRecord(workspaceRoot, 'changes', changeSetId);
  if (isApplying()) return 'applying';
  const record = read();
  if (record?.state !== 'applying') return record ? 'accepted' : 'none';
  if (applyingWorkspaces.has(workspaceRoot)) return 'interrupted';
  const pending = pendingChangeSets.get(changeSetId);
  const proposal = pending?.workspaceRoot === workspaceRoot ? pending : remote;
  const found = await inspectProposal(workspaceRoot, proposal, record.acceptedHunks);
  if (isApplying()) return 'applying';
  const latest = read();
  if (latest?.state !== 'applying') return latest ? 'accepted' : 'none';
  if (found === 'unclear') return 'interrupted';
  if (found === 'applied') {
    writeRecord(workspaceRoot, 'changes', { ...latest, state: 'accepted' });
    return 'accepted';
  }
  removeRecord(workspaceRoot, 'changes', changeSetId);
  return 'none';
}

interface ApplyOptions {
  changeSetId: string;
  acceptedHunks?: string[];
  expectedBaseRevision?: string;
  pending?: PendingChangeSet;
  remoteChangeSet?: SavedChangeSet;
}

/**
 * Applies a change that a person has approved, at most once. The journal has the intention before
 * the first file changes, so a repeated request never applies the change a second time.
 */
export async function applyChangeSetInWorkspace(
  workspaceRoot: string,
  opts: ApplyOptions
): Promise<ApplyResult> {
  const current = applyingWorkspaces.get(workspaceRoot);
  if (current?.changeSetId === opts.changeSetId) return current.result;
  const record = readRecord(workspaceRoot, 'changes', opts.changeSetId);
  if (record?.state === 'accepted') {
    pendingChangeSets.delete(opts.changeSetId);
    return { status: 'accepted', filePath: record.filePath };
  }
  if (current || activeFileWrites.has(workspaceRoot))
    return {
      status: record ? 'unknown' : 'unavailable',
      message: 'Another changeset is being applied. Retry after it finishes.',
    };
  if (opts.pending && pendingChangeSets.get(opts.changeSetId) !== opts.pending)
    return { status: 'unavailable', message: 'The proposal is no longer pending.' };

  const result = applyRecorded(workspaceRoot, opts, record).finally(() =>
    applyingWorkspaces.delete(workspaceRoot)
  );
  applyingWorkspaces.set(workspaceRoot, { changeSetId: opts.changeSetId, result });
  return result;
}

async function applyRecorded(
  workspaceRoot: string,
  opts: ApplyOptions,
  interrupted: ChangeRecord | undefined
): Promise<ApplyResult> {
  const { changeSetId, acceptedHunks } = opts;
  const proposal: SavedChangeSet = opts.pending ?? opts.remoteChangeSet ?? {};
  const { patch, baseRevision } = proposal;
  const changedFiles = proposal.changedFiles ?? (proposal.filePath ? [proposal.filePath] : []);
  const filePath = proposal.filePath ?? changedFiles[0];
  const removePending = () => {
    if (opts.pending && pendingChangeSets.get(changeSetId) === opts.pending)
      pendingChangeSets.delete(changeSetId);
  };
  const accepted = (hunks?: string[]): ApplyResult => {
    removePending();
    try {
      writeRecord(workspaceRoot, 'changes', {
        id: changeSetId,
        state: 'accepted',
        filePath,
        acceptedHunks: hunks,
      });
    } catch (error) {
      // The files show it too, so a later check finds the same answer.
      console.error('[Runtime] An applied change could not be recorded:', error);
    }
    return { status: 'accepted', filePath };
  };

  if (interrupted) {
    const found = await inspectProposal(workspaceRoot, proposal, interrupted.acceptedHunks);
    if (found === 'applied') return accepted(interrupted.acceptedHunks);
    if (found === 'unclear') return { status: 'unknown', filePath, message: OUTCOME_UNKNOWN };
    removeRecord(workspaceRoot, 'changes', changeSetId);
  }

  if (isProtectedProposal(proposal))
    return { status: 'unavailable', message: 'This proposal contains protected content.' };
  if (opts.expectedBaseRevision && opts.expectedBaseRevision !== baseRevision)
    return {
      status: 'conflicted',
      filePath,
      message: 'The proposal base revision has changed. Reopen the latest review.',
    };

  let isGitRepo = false;
  try {
    await fs.access(path.join(workspaceRoot, '.git'));
    await runHostGit(['rev-parse', 'HEAD'], { root: workspaceRoot });
    isGitRepo = true;
  } catch {
    isGitRepo = false;
  }

  /** Records the intention, runs the operation and removes the record if no file has changed. */
  const recorded = async (apply: () => Promise<ApplyResult>): Promise<ApplyResult> => {
    writeRecord(workspaceRoot, 'changes', {
      id: changeSetId,
      state: 'applying',
      filePath,
      acceptedHunks,
    });
    let result: ApplyResult;
    try {
      result = await apply();
    } catch (error) {
      const found = await inspectProposal(workspaceRoot, proposal, acceptedHunks).catch(
        () => 'unclear' as const
      );
      if (found === 'applied') return accepted(acceptedHunks);
      if (found === 'unclear') return { status: 'unknown', filePath, message: OUTCOME_UNKNOWN };
      removeRecord(workspaceRoot, 'changes', changeSetId);
      throw error;
    }
    if (result.status === 'accepted') return accepted(acceptedHunks);
    removeRecord(workspaceRoot, 'changes', changeSetId);
    if (result.status === 'rejected') removePending();
    return result;
  };

  if (isGitRepo && patch && patch.trim() && baseRevision)
    return recorded(async () => {
      const status = await new ChangeSetManager(workspaceRoot).applyChangeSet(
        {
          id: changeSetId,
          taskId: opts.remoteChangeSet?.taskId || changeSetId,
          baseRevision,
          status: 'pending',
          patch,
          changedFiles,
        },
        acceptedHunks
      );
      if (status === 'conflicted')
        return {
          status,
          filePath,
          message: 'Merge conflict detected while applying changeset',
        };
      return { status: status === 'rejected' ? 'rejected' : 'accepted', filePath };
    });

  if (patch || baseRevision)
    return { status: 'unavailable', message: 'The Git workspace is unavailable for this patch.' };
  const { originalContent, originalExists, modifiedContent } = proposal;
  if (filePath && originalContent !== undefined && modifiedContent !== undefined) {
    if (Array.isArray(acceptedHunks) && acceptedHunks.length === 0) {
      removePending();
      return { status: 'rejected', filePath };
    }
    if (Array.isArray(acceptedHunks))
      return {
        status: 'unavailable',
        filePath,
        message: 'This proposal supports whole-file approval only.',
      };
    const { safePath, exists, content } = await readWorkspaceFile(workspaceRoot, filePath);
    if (content !== originalContent || (originalExists !== undefined && exists !== originalExists))
      return {
        status: 'conflicted',
        filePath,
        message:
          'The original file changed after this proposal. Regenerate the change or restore the reviewed version.',
      };
    return recorded(async () => {
      await fs.mkdir(path.dirname(safePath), { recursive: true });
      await fs.writeFile(safePath, modifiedContent, {
        encoding: 'utf8',
        flag: exists ? 'w' : 'wx',
      });
      return { status: 'accepted', filePath };
    });
  }

  return {
    status: 'unavailable',
    message: 'No applicable changeset is available in the runtime',
  };
}

/** Proposals of one run that this process still has, except the ones that are already saved. */
export function pendingProposals(workspaceRoot: string, runId: string, saved: string[]) {
  return [...pendingChangeSets.values()]
    .filter(
      (pending) =>
        pending.workspaceRoot === workspaceRoot &&
        pending.runId === runId &&
        !saved.includes(pending.id)
    )
    .map(proposalData);
}

/** The proposal as the website and the database get it. */
function proposalData(pending: PendingChangeSet) {
  const { id: changeSetId, workspaceRoot: _root, runId: _run, ...data } = pending;
  return { changeSetId, ...data };
}

function loadEnvConfig() {
  const envPaths = [
    path.resolve(process.cwd(), 'apps/runtime/.env'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../.env'),
    path.resolve(process.cwd(), '../../.env'),
  ];
  for (const envPath of envPaths) {
    if (syncFs.existsSync(envPath)) {
      if (typeof process.loadEnvFile === 'function') {
        try {
          process.loadEnvFile(envPath);
        } catch {
          // Ignore
        }
      }
      try {
        const content = syncFs.readFileSync(envPath, 'utf8');
        for (const line of content.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const idx = trimmed.indexOf('=');
          if (idx > 0) {
            const key = trimmed.slice(0, idx).trim();
            const val = trimmed
              .slice(idx + 1)
              .trim()
              .replace(/^["']|["']$/g, '');
            if (!process.env[key] || process.env[key] === '') {
              process.env[key] = val;
            }
          }
        }
      } catch {
        // Ignore read error
      }
    }
  }
}

export class InvalidWorkspaceIdError extends Error {
  constructor(message = 'Invalid workspace identifier') {
    super(message);
    this.name = 'InvalidWorkspaceIdError';
  }
}

export function validateWorkspaceId(rawWorkspaceId: string): string {
  const parsed = RuntimeWorkspaceIdSchema.safeParse(rawWorkspaceId);
  if (!parsed.success) {
    throw new InvalidWorkspaceIdError();
  }
  return parsed.data;
}

function requestedWorkspaceId(req: http.IncomingMessage): string | undefined {
  const header = req.headers['x-workspace-id'];
  return typeof header === 'string' ? normalizeWorkspaceId(header) : undefined;
}

export function resolveWorkspaceRoot(workspaceId: string): string {
  const id = validateWorkspaceId(workspaceId);
  const currentRoot = path.resolve(
    process.env.BASE_WORKSPACE_ROOT || process.env.WORKSPACE_ROOT || process.cwd()
  );
  const segments = currentRoot.split(path.sep);
  const workspaceDirectoryIndex = segments.indexOf('.workspaces');
  const workspacesRoot =
    workspaceDirectoryIndex === -1
      ? path.join(currentRoot, '.workspaces')
      : segments.slice(0, workspaceDirectoryIndex + 1).join(path.sep);
  const workspaceRoot = assertWorkspacePath(workspacesRoot, id);
  const entry = syncFs.lstatSync(workspaceRoot, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink()) throw new InvalidWorkspaceIdError();
  return workspaceRoot;
}

function toContainerCwd(workspaceRoot: string, safeCwd: string): string {
  const rel = path.relative(workspaceRoot, safeCwd).replace(/\\/g, '/');
  if (!rel || rel === '.') {
    return '/workspace';
  }
  return path.posix.join('/workspace', rel);
}

export function setCorsHeaders(res: http.ServerResponse, req?: http.IncomingMessage): boolean {
  res.setHeader('Vary', 'Origin');

  const origin = req?.headers?.origin;
  if (!origin) {
    return true;
  }

  const allowedOrigins = getAllowedOrigins();
  if (!allowedOrigins.includes(origin)) {
    return false;
  }

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Workspace-Id');
  return true;
}

/** An error that says which answer the browser gets. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const statusOf = (error: unknown) => (error instanceof HttpError ? error.status : 500);

/** Far above a large source file or a request with images. */
export const MAX_BODY_BYTES = 32 * 1024 * 1024;

/** `null` for a missing or unreadable body. Throws if it is too large. */
export async function parseJsonBody<T>(
  req: http.IncomingMessage,
  maxBytes = MAX_BODY_BYTES
): Promise<T | null> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = [];
    let bytes = 0;
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      // The rest is still read, but not kept, so that the browser gets the answer.
      if (bytes > maxBytes) {
        chunks = [];
        reject(new HttpError(413, 'The request is too large.'));
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        // One character can lie in two chunks, so they are only read together.
        const body = Buffer.concat(chunks).toString('utf8');
        resolve(body ? (JSON.parse(body) as T) : null);
      } catch (_e) {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

function isProtectedRoute(pathname: string): boolean {
  return (
    pathname === '/api/v1/files' ||
    pathname.startsWith('/api/v1/files/') ||
    pathname === '/api/v1/exec' ||
    pathname.startsWith('/api/v1/exec/') ||
    pathname === '/api/v1/agent/run' ||
    pathname === '/api/v1/agent/task' ||
    pathname.startsWith('/api/v1/agent/runs/') ||
    pathname.startsWith('/api/v1/changesets/')
  );
}

function extractBearerToken(req: http.IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string') {
    return null;
  }
  const match = authHeader.match(/^Bearer\s+(.+)$/);
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function createPairingRequestHandler(
  tokenManager: TokenManager,
  deps?: PairingServerDependencies
) {
  const dockerManager = deps?.dockerManager ?? new DockerManager();
  const processManager = deps?.processManager ?? new ProcessManager(dockerManager);

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const originAllowed = setCorsHeaders(res, req);
    res.setHeader('Content-Type', 'application/json');

    if (!originAllowed) {
      res.writeHead(403);
      res.end(JSON.stringify({ ok: false, error: 'Origin not allowed' }));
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Anything on this computer can send any address, also one that cannot be read.
    const target = req.url?.startsWith('/') ? `http://127.0.0.1${req.url}` : '';
    if (!URL.canParse(target)) throw new HttpError(400, 'Invalid request address');
    const url = new URL(target);
    const pathname = url.pathname;
    const method = req.method?.toUpperCase();

    let workspaceId = '';
    let workspaceRoot = '';
    let operations: OperationsClient | undefined;
    if (isProtectedRoute(pathname)) {
      const token = extractBearerToken(req);
      const grant = token ? tokenManager.verifyLocalGrant(token) : null;
      if (!grant) {
        res.writeHead(401);
        res.end(JSON.stringify({ ok: false, error: 'Missing, invalid or expired runtime grant' }));
        return;
      }

      if (requestedWorkspaceId(req) !== grant.workspaceId) {
        res.writeHead(403);
        res.end(
          JSON.stringify({
            ok: false,
            error: 'Workspace ID missing or mismatched for runtime grant',
          })
        );
        return;
      }

      const authorization = await tokenManager.authorizeLocalGrant(token!);
      if (authorization !== 'allowed') {
        res.writeHead(authorization === 'revoked' ? 403 : 503);
        res.end(
          JSON.stringify({
            ok: false,
            error:
              authorization === 'revoked'
                ? 'Runtime access revoked'
                : 'Runtime authorization unavailable',
          })
        );
        return;
      }
      workspaceId = grant.workspaceId;
      operations = grant.operations;
      try {
        workspaceRoot = resolveWorkspaceRoot(workspaceId);
      } catch (err) {
        res.writeHead(403);
        res.end(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : 'Invalid workspace identifier',
          })
        );
        return;
      }
    }

    if (pathname === '/health' && method === 'GET') {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          service: 'local-runtime',
          status: 'ok',
          timestamp: Date.now(),
          version: '0.1.0',
        })
      );
      return;
    }

    if (pathname === '/api/v1/agent/info' && method === 'GET') {
      loadEnvConfig();
      const hasGemini = Boolean(process.env.GEMINI_API_KEY);
      const provider = hasGemini ? 'Gemini' : 'Ollama';
      const model = hasGemini
        ? process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
        : process.env.OLLAMA_MODEL || 'qwen3.5:4b';
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, provider, model }));
      return;
    }

    if (pathname === '/' && method === 'GET') {
      res.writeHead(200);
      res.end(
        JSON.stringify({
          name: 'Co-Vibe Runtime Daemon',
          status: 'active',
          ...tokenManager.getIdentity(),
        })
      );
      return;
    }

    if (
      (pathname === '/api/v1/pairing/verify' ||
        pathname === '/pairing/verify' ||
        pathname === '/pair') &&
      method === 'POST'
    ) {
      const body = await parseJsonBody<unknown>(req);
      const parsed = PairingVerifySchema.safeParse(body);

      if (!parsed.success) {
        res.writeHead(400);
        res.end(
          JSON.stringify({
            ok: false,
            error: 'Workspace and Worker pairing challenge required',
          })
        );
        return;
      }

      const controller = new AbortController();
      res.once('close', () => controller.abort());
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60 * 1000)]);
      const approval = await deps?.approvePairing?.(parsed.data, signal).catch(() => null);
      const grant = approval?.grant;
      if (controller.signal.aborted) return;
      if (
        !approval ||
        !grant ||
        grant.workspaceId !== parsed.data.workspaceId ||
        grant.exp * 1000 <= Date.now()
      ) {
        res.writeHead(401);
        res.end(
          JSON.stringify({
            ok: false,
            error: 'Pairing declined, invalid or expired',
          })
        );
        return;
      }

      const tokenInfo = tokenManager.createLocalGrant(
        grant.workspaceId,
        grant.exp * 1000,
        approval.checkAccess,
        approval.operations
      );
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(200);
      res.end(
        JSON.stringify({
          ok: true,
          token: tokenInfo.token,
          runtimeId: tokenInfo.runtimeId,
          expiresAt: tokenInfo.expiresAt,
        })
      );
      return;
    }

    if (
      (pathname === '/api/v1/pairing/status' || pathname === '/pairing/status') &&
      method === 'GET'
    ) {
      const token = extractBearerToken(req);
      const grant = token ? tokenManager.verifyLocalGrant(token) : null;
      const access =
        token && grant && grant.workspaceId === requestedWorkspaceId(req)
          ? await tokenManager.authorizeLocalGrant(token)
          : 'revoked';
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(access === 'unavailable' ? 503 : 200);
      res.end(
        JSON.stringify({
          ok: access !== 'unavailable',
          paired: access === 'allowed',
          ...tokenManager.getIdentity(),
        })
      );
      return;
    }

    // -------------------------------------------------------------------------
    // POST /api/v1/exec — Run a command inside workspace sandbox & stream NDJSON
    // -------------------------------------------------------------------------
    if (pathname === '/api/v1/exec' && method === 'POST') {
      const body = await parseJsonBody<any>(req);
      if (!body || typeof body.cmd !== 'string' || !body.cmd.trim()) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'Missing required field: cmd' }));
        return;
      }

      const cmd: string = body.cmd;
      const args: string[] = Array.isArray(body.args) ? body.args.map(String) : [];
      const rawCwd: string = typeof body.cwd === 'string' ? body.cwd : '.';

      // Security: unify validation through @co-vibe/security command policy
      try {
        validateCommandPolicy([cmd, ...args]);
      } catch (err) {
        res.writeHead(403);
        res.end(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : 'POLICY_VIOLATION',
          })
        );
        return;
      }

      // Security: validate cwd is within workspace root
      let safeCwd: string;
      try {
        safeCwd = assertWorkspacePath(workspaceRoot, rawCwd);
      } catch {
        res.writeHead(403);
        res.end(JSON.stringify({ ok: false, error: 'Working directory outside workspace root' }));
        return;
      }

      let containerId: string;
      try {
        await fs.mkdir(workspaceRoot, { recursive: true });
        containerId = await dockerManager.ensureWorkspaceContainer(workspaceId, workspaceRoot);
      } catch (err) {
        res.writeHead(503);
        res.end(
          JSON.stringify({
            ok: false,
            error: redactSecrets(
              err instanceof Error ? err.message : 'Sandbox container unavailable'
            ),
          })
        );
        return;
      }

      // Starting takes a moment. Nobody is left to see or stop a command of a closed page.
      if (res.destroyed) return;
      const executionId = crypto.randomUUID();
      const containerCwd = toContainerCwd(workspaceRoot, safeCwd);
      const earlyChunks: string[] = [];
      let streamStarted = false;

      const safeWrite = (payload: string) => {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.write(payload);
          } catch {
            // Ignore write errors on closed response streams
          }
        }
      };

      const safeEnd = () => {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.end();
          } catch {
            // Ignore end errors on closed response streams
          }
        }
      };

      const emitLine = (obj: Record<string, unknown>) => {
        const line = JSON.stringify(obj) + '\n';
        if (!streamStarted) {
          earlyChunks.push(line);
        } else {
          safeWrite(line);
        }
      };

      let proc;
      try {
        proc = await processManager.spawnProcess(containerId, [cmd, ...args], {
          processId: executionId,
          workspaceId,
          cwd: containerCwd,
          timeoutMs: 60000,
          attachStdin: true,
          onStdout: (chunk) => emitLine({ stream: 'stdout', chunk }),
          onStderr: (chunk) => emitLine({ stream: 'stderr', chunk }),
        });
      } catch (err) {
        res.writeHead(500);
        res.end(
          JSON.stringify({
            ok: false,
            error: redactSecrets(
              err instanceof Error ? err.message : 'Failed to start sandboxed process'
            ),
          })
        );
        return;
      }

      // Stream output as NDJSON lines: {"stream":"stdout","chunk":"..."} per line
      res.setHeader('Content-Type', 'application/x-ndjson');
      res.setHeader('Transfer-Encoding', 'chunked');
      res.writeHead(200);
      streamStarted = true;

      safeWrite(
        JSON.stringify({
          stream: 'system',
          executionId,
          chunk: `[System] Process started. Execution ID: ${executionId}\n`,
        }) + '\n'
      );
      for (const bufferedLine of earlyChunks) {
        safeWrite(bufferedLine);
      }

      const stopWithoutPage = () => {
        if (!res.writableEnded && processManager.getProcess(executionId)) {
          processManager.killProcess(executionId, 'SIGKILL').catch(() => {});
        }
      };
      if (res.destroyed) stopWithoutPage();
      else res.on('close', stopWithoutPage);

      proc
        .wait()
        .then((result) => {
          safeWrite(JSON.stringify({ stream: 'exit', exitCode: result.exitCode }) + '\n');
          safeEnd();
        })
        .catch((err: unknown) => {
          const msg = redactSecrets(err instanceof Error ? err.message : String(err));
          const code = (err as { code?: string })?.code;
          const prefix =
            code === 'TIMEOUT' ? '[Timeout]' : code === 'KILLED' ? '[Killed]' : '[Error]';
          safeWrite(JSON.stringify({ stream: 'system', chunk: `${prefix} ${msg}\n` }) + '\n');
          safeWrite(JSON.stringify({ stream: 'exit', exitCode: -1 }) + '\n');
          safeEnd();
        });

      return;
    }

    // POST /api/v1/exec/:id/kill — Terminate running sandbox process
    if (pathname.startsWith('/api/v1/exec/') && pathname.endsWith('/kill') && method === 'POST') {
      const parts = pathname.split('/');
      const executionId = parts.length === 6 ? parts[4] : '';
      const proc = executionId ? processManager.getProcess(executionId) : undefined;
      if (proc?.workspaceId === workspaceId) {
        if (await processManager.killProcess(executionId, 'SIGKILL')) {
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, message: 'Process terminated' }));
        } else {
          res.writeHead(504);
          res.end(
            JSON.stringify({
              ok: false,
              error: 'Docker did not confirm that the process stopped. It may still be running.',
            })
          );
        }
      } else {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Process not found' }));
      }
      return;
    }

    if (pathname.startsWith('/api/v1/exec/') && pathname.endsWith('/stdin') && method === 'POST') {
      const parts = pathname.split('/');
      const executionId = parts.length === 6 ? parts[4] : '';
      const body = await parseJsonBody<any>(req);
      const input = typeof body?.input === 'string' ? body.input : '';

      const proc = executionId ? processManager.getProcess(executionId) : undefined;
      const written =
        proc?.workspaceId === workspaceId && processManager.writeStdin(executionId, input);
      if (!written) {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Process not found or stdin closed' }));
        return;
      }

      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // -------------------------------------------------------------------------
    // POST /api/v1/agent/run — Autonomous AI Agent Task Execution (NDJSON Stream)
    // -------------------------------------------------------------------------
    if (
      (pathname === '/api/v1/agent/run' || pathname === '/api/v1/agent/task') &&
      method === 'POST'
    ) {
      const body = await parseJsonBody<{
        prompt?: string;
        taskId?: string;
        runId?: string;
        image?: { mimeType?: string; base64?: string; data?: string };
        images?: Array<{ mimeType?: string; base64?: string; data?: string }>;
      }>(req);
      if (!body || typeof body.prompt !== 'string' || !body.prompt.trim()) {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'Missing required field: prompt' }));
        return;
      }

      const taskId = body.taskId || crypto.randomUUID();
      const runId = body.runId || crypto.randomUUID();
      const isolationId = crypto.randomUUID();
      let run: AgentRun | undefined;
      try {
        await fs.mkdir(workspaceRoot, { recursive: true });
        run = AgentRun.start(workspaceRoot, runId, isolationId);
      } catch (error) {
        console.error('[Runtime] An agent run could not be recorded:', error);
        res.writeHead(500);
        res.end(
          JSON.stringify({
            ok: false,
            error: 'The run could not be recorded, so it was not started.',
          })
        );
        return;
      }
      if (!run) {
        res.writeHead(409);
        res.end(
          JSON.stringify({ ok: false, error: 'This agent run was already started or cancelled' })
        );
        return;
      }
      const unresolved = new AbortController();
      const signal = AbortSignal.any([run.signal, unresolved.signal]);

      const rawImage = body.image || (body.images && body.images[0]);
      let attachedImage: { mimeType: string; data: string } | undefined;
      if (rawImage) {
        const rawData = rawImage.data || rawImage.base64 || '';
        if (rawData) {
          attachedImage = {
            mimeType: rawImage.mimeType || 'image/png',
            data: rawData.replace(/^data:[^;]+;base64,/, ''),
          };
        }
      }

      // Stream progress events as NDJSON
      res.setHeader('Content-Type', 'application/x-ndjson');
      res.setHeader('Transfer-Encoding', 'chunked');
      res.writeHead(200);

      const writeProgress = (payload: AgentTaskProgressPayload) => {
        try {
          res.write(JSON.stringify({ ...payload, message: redactSecrets(payload.message) }) + '\n');
        } catch {
          // Client stream connection closed or write error
        }
      };

      if (attachedImage) {
        writeProgress({
          taskId,
          runId,
          state: 'PLANNING',
          stepName: 'Visual Context',
          message: 'Visual snapshot attached to AI context',
          percentage: 15,
          image: {
            mimeType: attachedImage.mimeType,
            base64: attachedImage.data,
          },
        });
      }

      let worktreePath: string | null = null;
      let worktreeManager: GitWorktreeManager | null = null;
      let baseRevision: string | null = null;
      let executionRoot = workspaceRoot;
      let usesSandbox = false;
      let outcome: Pick<AgentTaskProgressPayload, 'state' | 'stepName' | 'message'>;
      const toolRegistry = new ToolRegistry({ policy: toolPolicy });

      try {
        // Initialize isolated Git worktree only if workspaceRoot itself is a Git repo with a HEAD commit
        try {
          await fs.access(path.join(workspaceRoot, '.git'));
          await dockerManager.protectGitMetadata(workspaceId, workspaceRoot);
          const { stdout: headSha } = await runHostGit(['rev-parse', 'HEAD'], {
            root: workspaceRoot,
          });
          const trimmedSha = headSha.trim();
          if (trimmedSha) {
            baseRevision = trimmedSha;
            worktreeManager = new GitWorktreeManager(workspaceRoot);
            worktreePath = worktreePathOf(workspaceRoot, isolationId);
            await fs.mkdir(path.dirname(worktreePath), { recursive: true });
            await worktreeManager.createWorktree(baseRevision, worktreePath);
            executionRoot = worktreePath;
          }
        } catch {
          // Non-git workspace or no HEAD commit yet; operate in workspaceRoot staging mode
          worktreePath = null;
          worktreeManager = null;
          baseRevision = null;
          executionRoot = workspaceRoot;
        }

        // Collect existing workspace files for context retrieval
        const workspaceFiles = new Map<string, string>();
        let containsProtectedContent = false;
        const readFilesRecursively = async (dir: string, relative: string) => {
          try {
            const entries = await fs.readdir(dir, { withFileTypes: true });
            for (const entry of entries) {
              if (
                entry.name === 'node_modules' ||
                entry.name === '.git' ||
                entry.name === '.workspaces'
              )
                continue;
              if (isSensitiveWorkspacePath(entry.name)) {
                containsProtectedContent = true;
                continue;
              }
              const fullPath = path.join(dir, entry.name);
              const relPath = relative ? `${relative}/${entry.name}` : entry.name;
              if (entry.isDirectory()) {
                await readFilesRecursively(fullPath, relPath);
              } else if (entry.isFile()) {
                try {
                  const content = await fs.readFile(fullPath, 'utf8');
                  const sanitized = redactSecrets(content);
                  if (sanitized !== content) containsProtectedContent = true;
                  workspaceFiles.set(relPath, sanitized);
                } catch {
                  // Ignore unreadable binary or permission-restricted files
                }
              }
            }
          } catch {
            // Ignore unreadable directory
          }
        };

        await readFilesRecursively(executionRoot, '');

        // Initialize tool registry with worktree-scoped filesystem & sandboxed shell execution tools
        const changedFiles = new Set<string>();
        const gate = new OperationGate({
          client: operations,
          docker: dockerManager,
          processes: processManager,
          workspaceRoot,
          workspaceId,
          taskId,
          runId,
          executionRoot,
          snapshotFolder: snapshotsOf(workspaceRoot, isolationId),
          sandboxKey: isolationKey(workspaceRoot, isolationId),
          noteSandbox: () => {
            run.noteSandbox();
            usesSandbox = true;
          },
          changedFiles: () => [...changedFiles].sort(),
          report: (operation) =>
            writeProgress({
              taskId,
              runId,
              state: 'EXECUTING',
              stepName: 'Approval',
              message:
                operation.status === 'pending'
                  ? 'A command waits for approval'
                  : `Command ${operation.status}`,
              operation: { id: operation.id, status: operation.status },
            }),
          signal,
        });
        /** The only path from the agent to running code. */
        const runApproved = async (request: OperationRequest) => {
          // The person sees no question for these, so they have to be told why nothing ran.
          const explain = (message: string) =>
            writeProgress({ taskId, runId, state: 'EXECUTING', stepName: 'Approval', message });
          if (!worktreePath) {
            explain(
              'A command was not run. Commands of the agent need a Git repository with at least one commit in the workspace folder.'
            );
            throw new Error('AGENT_ISOLATION_REQUIRED: commands require an isolated Git worktree');
          }
          if (containsProtectedContent) {
            explain(
              'A command was not run, because the workspace has a protected file or something that looks like a secret.'
            );
            throw new Error(
              'AGENT_PROTECTED_CONTEXT: commands require a workspace snapshot without protected files or recognized secrets'
            );
          }
          try {
            return await gate.run(request);
          } catch (error) {
            // The model would only see this as a failed tool, and would continue.
            if (error instanceof OperationUnresolved) unresolved.abort(error);
            throw error;
          }
        };
        const sandboxExecutor: ShellCommandExecutor = (command, args, opts) =>
          runApproved({
            tool: opts?.tool ?? 'run_command',
            command: [command, ...args],
            cwd: path
              .relative(
                executionRoot,
                opts?.cwd ? assertWorkspacePath(executionRoot, opts.cwd) : executionRoot
              )
              .replace(/\\/g, '/'),
            timeoutMs: opts?.timeoutMs,
          });

        const { readFileTool, writeFileTool, listDirTool } = createFilesystemTools(executionRoot);
        const { runCommandTool, runTestsTool } = createShellTools({
          workspaceRoot: executionRoot,
          executor: sandboxExecutor,
        });

        const stagingWriteFileTool = {
          ...writeFileTool,
          execute: async ({ path: targetPath, content }: { path: string; content: string }) => {
            const safeExecPath = assertModelWorkspacePath(executionRoot, targetPath);
            let originalContent = '';
            let originalExists = true;
            const relPath = path.relative(executionRoot, safeExecPath).replace(/\\/g, '/');
            if (worktreeManager && worktreePath && baseRevision) {
              const committed = await worktreeManager.readCommittedFile(
                executionRoot,
                baseRevision,
                relPath
              );
              originalExists = committed !== null;
              originalContent = committed ?? '';
            } else {
              try {
                originalContent = await fs.readFile(safeExecPath, 'utf8');
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                originalExists = false;
              }
            }

            if (protectedReviewContent(relPath, originalContent, content))
              throw new Error(
                'This file may contain sensitive values and cannot be staged for AI review.'
              );
            let patch: string | undefined;
            let hunks: string[] | undefined;

            if (worktreeManager && worktreePath && baseRevision) {
              await fs.mkdir(path.dirname(safeExecPath), { recursive: true });
              await fs.writeFile(safeExecPath, content, 'utf8');

              await worktreeManager.trackNewFile(executionRoot, relPath).catch(() => {});

              patch = await worktreeManager.generatePatch(executionRoot, baseRevision, relPath);
              hunks = extractPatchHunkIds(patch);
            }

            const changeSetId = crypto.randomUUID();
            const createdAt = Date.now();
            changedFiles.add(relPath);
            // No proposal appears after a cancellation.
            signal.throwIfAborted();
            const proposal: PendingChangeSet = {
              id: changeSetId,
              runId,
              filePath: relPath,
              originalContent,
              originalExists,
              modifiedContent: content,
              workspaceRoot,
              ...(baseRevision ? { baseRevision } : {}),
              ...(patch ? { patch } : {}),
              changedFiles: [relPath],
              ...(hunks && hunks.length > 0 ? { hunks } : {}),
              createdAt,
            };
            pendingChangeSets.set(changeSetId, proposal);

            writeProgress({
              taskId,
              runId,
              state: 'AWAITING_APPROVAL',
              stepName: 'Diff Review',
              message: `Proposed modifications to ${targetPath}`,
              percentage: 70,
              diffData: proposalData(proposal),
            });

            return `File modification staged for ${targetPath}. Side-by-side diff awaiting human review before saving to disk.`;
          },
        };

        toolRegistry.register(readFileTool);
        toolRegistry.register(stagingWriteFileTool);
        toolRegistry.register(listDirTool);
        toolRegistry.register(runCommandTool);
        toolRegistry.register(runTestsTool);

        // Wire TestRunner validation when workspace has a runnable JS test suite
        let validateTask: (() => Promise<TestResult>) | undefined;
        try {
          const pkgRaw = await fs.readFile(path.join(executionRoot, 'package.json'), 'utf8');
          const pkg = JSON.parse(pkgRaw);
          const deps = { ...pkg.dependencies, ...pkg.devDependencies };
          const hasTestRunner = Boolean(deps['vitest'] || deps['jest'] || deps['mocha']);
          if (hasTestRunner && worktreePath && !containsProtectedContent) {
            const runner = new TestRunner(processManager);
            validateTask = async () => {
              // The agent may have changed this file, so it is read again each time.
              const packageJson = await fs
                .readFile(path.join(executionRoot, 'package.json'), 'utf8')
                .catch(() => null);
              try {
                const { stdout, stderr, exitCode } = await runApproved({
                  tool: 'automatic_tests',
                  command: testCommandFor(packageJson),
                  cwd: '',
                });
                return runner.parseOutput(stdout, stderr, exitCode);
              } catch (error) {
                if (error instanceof OperationNotRun)
                  return { passed: false, failedSpecs: [], notRun: error.reason };
                if (error instanceof OperationStopped)
                  return { passed: false, failedSpecs: [], notRun: error.message };
                throw error;
              }
            };
          }
        } catch {
          // No package.json or unparseable; skip automated TestRunner validation
        }

        // Ensure .env is loaded
        loadEnvConfig();

        // Create configured AI provider (Gemini or Ollama)
        const provider = createAIProvider();

        const orchestrator = new AgentOrchestrator({
          provider,
          toolRegistry,
          stateMachine: new AgentStateMachine('created'),
          contextRetriever: new ContextRetriever(),
          taskId,
          runId,
          workspaceFiles,
          validateTask,
          onProgress: writeProgress,
          signal,
        });

        const result = await orchestrator.runTask(body.prompt, attachedImage);

        outcome = {
          state: 'SUCCESS',
          stepName: 'Task Complete',
          message: redactSecrets(result) || 'Agent completed task successfully.',
        };
      } catch (err: any) {
        const lost = unresolved.signal.reason;
        outcome =
          lost && !run.signal.aborted
            ? { state: 'FAILED', stepName: 'Execution Error', message: redactSecrets(lost.message) }
            : signal.aborted
              ? {
                  state: 'CANCELLED',
                  stepName: 'Task Cancelled',
                  message: 'The agent has stopped. It changed none of your project files.',
                }
              : {
                  state: 'FAILED',
                  stepName: 'Execution Error',
                  message: redactSecrets(err?.message || String(err)),
                };
      }

      // A result is reported only when nothing of this run is active any more.
      let stopped = true;
      try {
        await toolRegistry.settled();
        // Each command removed its own sandbox. This finds one that could not be removed then.
        if (usesSandbox)
          await dockerManager.removeWorkspaceContainers(isolationKey(workspaceRoot, isolationId));
      } catch (error) {
        stopped = false;
        console.error('[Runtime] The sandbox of an agent run could not be removed:', error);
      }
      if (worktreePath) await removeWorktree(workspaceRoot, isolationId);
      if (outcome.state === 'CANCELLED' && !stopped) {
        run.finish();
      } else {
        const state = { SUCCESS: 'completed', CANCELLED: 'cancelled' } as const;
        run.finish(state[outcome.state as keyof typeof state] ?? 'failed', outcome.message);
        writeProgress({ taskId, runId, ...outcome, percentage: 100 });
      }
      res.end();
      return;
    }

    // POST /api/v1/agent/runs/:runId/cancel — Stop a run. Safe to repeat.
    const cancelRoute = /^\/api\/v1\/agent\/runs\/([^/]+)\/cancel$/.exec(pathname);
    if (cancelRoute && method === 'POST') {
      try {
        const report = await cancelRun(
          workspaceRoot,
          decodeURIComponent(cancelRoute[1]),
          dockerManager
        );
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, ...report }));
      } catch (error) {
        res.writeHead(500);
        res.end(
          JSON.stringify({
            ok: false,
            error: redactSecrets(error instanceof Error ? error.message : String(error)),
          })
        );
      }
      return;
    }

    // -------------------------------------------------------------------------
    // ChangeSet Endpoints: Accept & Reject Human Review Gate
    // -------------------------------------------------------------------------
    if (pathname.startsWith('/api/v1/changesets/')) {
      if (pathname.endsWith('/accept') && method === 'POST') {
        const id = pathname.slice('/api/v1/changesets/'.length, -'/accept'.length);
        const body = await parseJsonBody<{
          acceptedHunks?: string[];
          expectedBaseRevision?: string;
        }>(req);
        const parsed = ChangeSetAcceptBodySchema.safeParse(
          body === null &&
            (Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'])
            ? null
            : (body ?? {})
        );
        if (!parsed.success) {
          res.writeHead(400);
          res.end(JSON.stringify({ ok: false, error: 'Invalid changeset selection' }));
          return;
        }
        const { acceptedHunks, expectedBaseRevision } = parsed.data;
        const proposal = pendingChangeSets.get(id);
        const pending = proposal?.workspaceRoot === workspaceRoot ? proposal : undefined;
        if (pending || readRecord(workspaceRoot, 'changes', id)) {
          try {
            await dockerManager.protectGitMetadata(workspaceId, workspaceRoot);
            const result = await applyChangeSetInWorkspace(workspaceRoot, {
              changeSetId: id,
              acceptedHunks,
              expectedBaseRevision,
              pending,
            });

            if (result.status === 'conflicted') {
              res.writeHead(409, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  ok: false,
                  success: false,
                  status: 'conflicted',
                  error: result.message || 'Merge conflict detected while applying changeset',
                })
              );
              return;
            }

            if (result.status === 'unavailable' || result.status === 'unknown') {
              res.writeHead(409, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  ok: false,
                  success: false,
                  ...(result.status === 'unknown' ? { code: 'CHANGESET_OUTCOME_UNKNOWN' } : {}),
                  error: result.message || 'Proposal unavailable',
                })
              );
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                ok: true,
                success: true,
                status: result.status,
                filePath: result.filePath,
              })
            );
          } catch (error) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                ok: false,
                success: false,
                error: redactSecrets(error instanceof Error ? error.message : String(error)),
              })
            );
          }
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, success: false, error: 'ChangeSet not found' }));
        return;
      }

      if (pathname.endsWith('/reject') && method === 'POST') {
        const id = pathname.slice('/api/v1/changesets/'.length, -'/reject'.length);
        if (applyingWorkspaces.has(workspaceRoot)) {
          res.writeHead(409);
          res.end(JSON.stringify({ ok: false, error: 'A changeset is being applied.' }));
          return;
        }
        if (readRecord(workspaceRoot, 'changes', id)) {
          res.writeHead(409);
          res.end(JSON.stringify({ ok: false, error: 'This change may already be in the files.' }));
          return;
        }
        if (pendingChangeSets.get(id)?.workspaceRoot !== workspaceRoot) {
          res.writeHead(404);
          res.end(JSON.stringify({ ok: false, error: 'ChangeSet not found' }));
          return;
        }
        pendingChangeSets.delete(id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, success: true, status: 'rejected' }));
        return;
      }

      if (method === 'GET') {
        const id = pathname.slice('/api/v1/changesets/'.length);
        const pending = pendingChangeSets.get(id);
        if (pending?.workspaceRoot !== workspaceRoot) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'ChangeSet not found' }));
          return;
        }
        if (
          protectedReviewContent(pending.filePath, pending.originalContent, pending.modifiedContent)
        ) {
          res.writeHead(403);
          res.end(
            JSON.stringify({ ok: false, error: 'This proposal contains protected content.' })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const { workspaceRoot: _root, runId: _run, ...review } = pending;
        res.end(JSON.stringify({ ok: true, changeset: review }));
        return;
      }
    }

    // File System Endpoints
    if (pathname === '/api/v1/files' || pathname.startsWith('/api/v1/files/')) {
      const targetPath = url.searchParams.get('path') || '.';
      let safePath: string;
      try {
        safePath = assertWorkspacePath(workspaceRoot, targetPath);
      } catch (e: any) {
        res.writeHead(403);
        res.end(JSON.stringify({ ok: false, error: e.message || 'Path not allowed' }));
        return;
      }

      if (pathname === '/api/v1/files' && method === 'GET') {
        try {
          await fs.mkdir(safePath, { recursive: true });

          // Seed real starter files if newly initialized workspace directory
          const initMarker = path.join(workspaceRoot, '.initialized');
          let isInitialized = false;
          try {
            await fs.access(initMarker);
            isInitialized = true;
          } catch {
            isInitialized = false;
          }

          if (!isInitialized) {
            try {
              const existing = await fs.readdir(workspaceRoot);
              if (existing.length === 0) {
                await fs.writeFile(
                  path.join(workspaceRoot, 'README.md'),
                  '# Workspace\n\nWelcome to your collaborative workspace.\n',
                  'utf8'
                );
                await fs.writeFile(
                  path.join(workspaceRoot, 'package.json'),
                  JSON.stringify({ name: 'workspace', version: '1.0.0', type: 'module' }, null, 2),
                  'utf8'
                );
                await fs.mkdir(path.join(workspaceRoot, 'src'), { recursive: true });
                await fs.writeFile(
                  path.join(workspaceRoot, 'src', 'index.js'),
                  "console.log('Hello from Co-Vibe!');\n",
                  'utf8'
                );
              }
              await fs.writeFile(initMarker, new Date().toISOString(), 'utf8');
            } catch {
              // Ignore seeding errors in constrained environments
            }
          }

          const buildTree = async (currentPath: string, relativePath: string): Promise<any[]> => {
            const items = await fs.readdir(currentPath, { withFileTypes: true });
            const result = [];
            for (const item of items) {
              if (
                item.name === 'node_modules' ||
                item.name === '.git' ||
                item.name === '.initialized'
              )
                continue;
              const itemRelativePath =
                relativePath === '.' ? item.name : `${relativePath}/${item.name}`;
              if (item.isDirectory()) {
                result.push({
                  id: itemRelativePath,
                  name: item.name,
                  type: 'folder',
                  // One folder that cannot be read must not hide all other files.
                  children: await buildTree(
                    path.join(currentPath, item.name),
                    itemRelativePath
                  ).catch(() => []),
                });
              } else {
                result.push({
                  id: itemRelativePath,
                  name: item.name,
                  type: 'file',
                });
              }
            }
            return result.sort((a, b) => {
              if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
              return a.name.localeCompare(b.name);
            });
          };

          const tree = await buildTree(safePath, targetPath);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, files: tree }));
        } catch (e: any) {
          res.writeHead(500);
          res.end(JSON.stringify({ ok: false, error: e.message }));
        }
        return;
      }

      if (pathname === '/api/v1/files/content' && method === 'GET') {
        try {
          const content = await fs.readFile(safePath, 'utf8');
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, content }));
        } catch (e: any) {
          res.writeHead(e.code === 'ENOENT' ? 404 : 500);
          res.end(
            JSON.stringify({
              ok: false,
              error: e.code === 'ENOENT' ? 'File not found' : 'Could not read file',
            })
          );
        }
        return;
      }

      const mutating = method !== 'GET';
      if (mutating && path.relative(workspaceRoot, safePath) === '') {
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: 'A path inside the workspace is required' }));
        return;
      }
      if (mutating && applyingWorkspaces.has(workspaceRoot)) {
        res.writeHead(409);
        res.end(
          JSON.stringify({
            ok: false,
            error: 'Another workspace file operation is in progress. Retry shortly.',
          })
        );
        return;
      }
      if (mutating)
        activeFileWrites.set(workspaceRoot, (activeFileWrites.get(workspaceRoot) ?? 0) + 1);
      try {
        if (pathname === '/api/v1/files/content' && method === 'PUT') {
          try {
            const body = await parseJsonBody<any>(req);
            if (!body || typeof body.content !== 'string') {
              res.writeHead(400);
              res.end(JSON.stringify({ ok: false, error: 'Invalid content' }));
              return;
            }
            await fs.mkdir(path.dirname(safePath), { recursive: true });
            await fs.writeFile(safePath, body.content, 'utf8');
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true }));
          } catch (e: any) {
            res.writeHead(statusOf(e));
            res.end(JSON.stringify({ ok: false, error: e.message }));
          }
          return;
        }

        if (pathname === '/api/v1/files' && method === 'POST') {
          try {
            const body = await parseJsonBody<any>(req);
            if (!body || !body.type || !['file', 'folder'].includes(body.type)) {
              res.writeHead(400);
              res.end(JSON.stringify({ ok: false, error: 'Invalid type' }));
              return;
            }
            if (body.type === 'folder') {
              // Without a new folder, it was there already.
              if (!(await fs.mkdir(safePath, { recursive: true })))
                throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
            } else {
              // Check if directory exists, if not create it
              await fs.mkdir(path.dirname(safePath), { recursive: true });
              // Never empties a file that exists.
              await fs.writeFile(safePath, '', { encoding: 'utf8', flag: 'wx' });
            }
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true }));
          } catch (e: any) {
            const exists = e.code === 'EEXIST';
            res.writeHead(exists ? 409 : statusOf(e));
            res.end(
              JSON.stringify({
                ok: false,
                error: exists ? 'A file or folder with this name already exists.' : e.message,
              })
            );
          }
          return;
        }

        if (pathname === '/api/v1/files' && method === 'DELETE') {
          try {
            // Remove the file or directory recursively
            await fs.rm(safePath, { recursive: true, force: true });
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true }));
          } catch (e: any) {
            res.writeHead(500);
            res.end(JSON.stringify({ ok: false, error: e.message }));
          }
          return;
        }
      } finally {
        if (mutating) {
          const remaining = (activeFileWrites.get(workspaceRoot) ?? 1) - 1;
          if (remaining) activeFileWrites.set(workspaceRoot, remaining);
          else activeFileWrites.delete(workspaceRoot);
        }
      }
    }

    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
  };

  // A failed request must not end the runtime, and with it all runs and terminals.
  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    try {
      await handle(req, res);
    } catch (error) {
      const known = error instanceof HttpError;
      if (!known)
        console.error(
          '[Runtime] A request failed:',
          redactSecrets(error instanceof Error ? (error.stack ?? error.message) : String(error))
        );
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(statusOf(error), { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: known ? error.message : 'The request failed.' }));
    }
  };
}

export function createPairingServer(
  tokenManager: TokenManager = new TokenManager(),
  deps?: PairingServerDependencies
): http.Server {
  const handler = createPairingRequestHandler(tokenManager, deps);
  return http.createServer(handler);
}
