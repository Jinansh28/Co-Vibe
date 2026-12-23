import http from 'node:http';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ChangeSetAcceptBodySchema,
  PairingVerifySchema,
  RuntimeWorkspaceIdSchema,
  normalizeWorkspaceId,
  type AgentTaskProgressPayload,
} from '@co-vibe/protocol';
import { TokenManager } from '../auth/tokenManager.js';
import type { ApproveRuntimePairing } from './runtimePairing.js';
import { DockerManager } from '../docker/DockerManager.js';
import { ProcessManager } from '../process/ProcessManager.js';
import { TestRunner } from '../process/TestRunner.js';
import {
  assertWorkspacePath,
  assertModelWorkspacePath,
  isSensitiveWorkspacePath,
  redactSecrets,
  validateCommandPolicy,
} from '@co-vibe/security';
import { GitWorktreeManager, extractPatchHunkIds } from '@co-vibe/git';
import {
  AgentOrchestrator,
  AgentStateMachine,
  ChangeSetManager,
  ToolRegistry,
  createFilesystemTools,
  createShellTools,
  createAIProvider,
  type ShellCommandExecutor,
} from '@co-vibe/agent';
import { ContextRetriever } from '@co-vibe/context';

const execFileAsync = promisify(execFile);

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
export const applyingWorkspaces = new Set<string>();
const activeFileWrites = new Map<string, number>();

const REMEMBERED_IDS = 1_000;
/**
 * Changes that this process has written to the files. If the Worker could not save the decision,
 * the person accepts again, and the answer comes from here instead of applying the patch twice.
 */
export const appliedChangeSets = new Map<string, { workspaceRoot: string; filePath?: string }>();
/** Runs that this process has started, by workspace. A repeated request must not start one again. */
const startedRuns = new Map<string, true>();

/** Keeps the newest entries only, so a long session does not grow without limit. */
function remember<T>(memory: Map<string, T>, key: string, value: T): void {
  memory.set(key, value);
  if (memory.size > REMEMBERED_IDS) memory.delete(memory.keys().next().value!);
}

export async function applyChangeSetInWorkspace(
  workspaceRoot: string,
  opts: {
    changeSetId: string;
    acceptedHunks?: string[];
    expectedBaseRevision?: string;
    pending?: PendingChangeSet;
    remoteChangeSet?: {
      id?: string;
      taskId?: string;
      baseRevision?: string;
      patch?: string;
      changedFiles?: string[];
    };
  }
): Promise<{
  status: 'accepted' | 'rejected' | 'conflicted' | 'unavailable';
  filePath?: string;
  message?: string;
}> {
  if (applyingWorkspaces.has(workspaceRoot) || activeFileWrites.has(workspaceRoot))
    return {
      status: 'unavailable',
      message: 'Another changeset is being applied. Retry after it finishes.',
    };
  if (opts.pending && pendingChangeSets.get(opts.changeSetId) !== opts.pending)
    return { status: 'unavailable', message: 'The proposal is no longer pending.' };
  applyingWorkspaces.add(workspaceRoot);
  try {
    const removePending = () => {
      if (opts.pending && pendingChangeSets.get(opts.changeSetId) === opts.pending) {
        pendingChangeSets.delete(opts.changeSetId);
      }
    };
    if (
      opts.pending &&
      protectedReviewContent(
        opts.pending.filePath,
        opts.pending.originalContent,
        opts.pending.modifiedContent
      )
    )
      return { status: 'unavailable', message: 'This proposal contains protected content.' };
    const patch = opts.pending?.patch ?? opts.remoteChangeSet?.patch;
    const baseRevision = opts.pending?.baseRevision ?? opts.remoteChangeSet?.baseRevision;
    const changedFiles =
      opts.pending?.changedFiles ??
      opts.remoteChangeSet?.changedFiles ??
      (opts.pending?.filePath ? [opts.pending.filePath] : []);
    const filePath = opts.pending?.filePath ?? changedFiles[0];
    if (opts.expectedBaseRevision && opts.expectedBaseRevision !== baseRevision)
      return {
        status: 'conflicted',
        filePath,
        message: 'The proposal base revision has changed. Reopen the latest review.',
      };

    let isGitRepo = false;
    try {
      await fs.access(path.join(workspaceRoot, '.git'));
      await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: workspaceRoot });
      isGitRepo = true;
    } catch {
      isGitRepo = false;
    }

    if (isGitRepo && patch && patch.trim() && baseRevision) {
      const manager = new ChangeSetManager(workspaceRoot);
      const status = await manager.applyChangeSet(
        {
          id: opts.changeSetId,
          taskId: opts.remoteChangeSet?.taskId || opts.changeSetId,
          baseRevision,
          status: 'pending',
          patch,
          changedFiles,
        },
        opts.acceptedHunks
      );

      if (status === 'conflicted') {
        return {
          status: 'conflicted',
          filePath,
          message: 'Merge conflict detected while applying changeset',
        };
      }
      if (status === 'rejected') {
        removePending();
        return { status: 'rejected', filePath };
      }
      removePending();
      remember(appliedChangeSets, opts.changeSetId, { workspaceRoot, filePath });
      return { status: 'accepted', filePath };
    }

    if (patch || baseRevision)
      return { status: 'unavailable', message: 'The Git workspace is unavailable for this patch.' };
    if (opts.pending) {
      if (Array.isArray(opts.acceptedHunks) && opts.acceptedHunks.length === 0) {
        removePending();
        return { status: 'rejected', filePath: opts.pending.filePath };
      }
      if (Array.isArray(opts.acceptedHunks))
        return {
          status: 'unavailable',
          filePath,
          message: 'This proposal supports whole-file approval only.',
        };
      const safePath = assertWorkspacePath(workspaceRoot, opts.pending.filePath);
      let currentContent = '';
      let exists = true;
      try {
        currentContent = await fs.readFile(safePath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        exists = false;
      }
      if (
        currentContent !== opts.pending.originalContent ||
        (opts.pending.originalExists !== undefined && exists !== opts.pending.originalExists)
      )
        return {
          status: 'conflicted',
          filePath,
          message:
            'The original file changed after this proposal. Regenerate the change or restore the reviewed version.',
        };
      await fs.mkdir(path.dirname(safePath), { recursive: true });
      await fs.writeFile(safePath, opts.pending.modifiedContent, {
        encoding: 'utf8',
        flag: exists ? 'w' : 'wx',
      });
      removePending();
      remember(appliedChangeSets, opts.changeSetId, { workspaceRoot, filePath });
      return { status: 'accepted', filePath: opts.pending.filePath };
    }

    return {
      status: 'unavailable',
      message: 'No applicable changeset is available in the runtime',
    };
  } finally {
    applyingWorkspaces.delete(workspaceRoot);
  }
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

export async function parseJsonBody<T>(req: http.IncomingMessage): Promise<T | null> {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      try {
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

  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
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

    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;
    const method = req.method?.toUpperCase();

    let workspaceId = '';
    let workspaceRoot = '';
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
        approval.checkAccess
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

      res.on('close', () => {
        if (!res.writableEnded && processManager.getProcess(executionId)) {
          processManager.killProcess(executionId, 'SIGKILL').catch(() => {});
        }
      });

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
        await processManager.killProcess(executionId, 'SIGKILL');
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, message: 'Process terminated' }));
      } else {
        res.writeHead(404);
        res.end(JSON.stringify({ ok: false, error: 'Process not found or already exited' }));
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

      if (body.runId) {
        const run = `${workspaceId}/${body.runId}`;
        if (startedRuns.has(run)) {
          res.writeHead(409);
          res.end(JSON.stringify({ ok: false, error: 'This agent run was already started' }));
          return;
        }
        remember(startedRuns, run, true);
      }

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

      await fs.mkdir(workspaceRoot, { recursive: true });

      // Stream progress events as NDJSON
      res.setHeader('Content-Type', 'application/x-ndjson');
      res.setHeader('Transfer-Encoding', 'chunked');
      res.writeHead(200);

      const taskId = body.taskId || crypto.randomUUID();
      const runId = body.runId || crypto.randomUUID();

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

      const isolationId = crypto.randomUUID();
      let worktreePath: string | null = null;
      let worktreeManager: GitWorktreeManager | null = null;
      let isolatedContainerId: string | undefined;
      let baseRevision: string | null = null;
      let executionRoot = workspaceRoot;

      try {
        // Initialize isolated Git worktree only if workspaceRoot itself is a Git repo with a HEAD commit
        try {
          await fs.access(path.join(workspaceRoot, '.git'));
          const { stdout: headSha } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
            cwd: workspaceRoot,
          });
          const trimmedSha = headSha.trim();
          if (trimmedSha) {
            baseRevision = trimmedSha;
            worktreeManager = new GitWorktreeManager(workspaceRoot);
            worktreePath = path.join(
              os.tmpdir(),
              'co-vibe-worktrees',
              `${workspaceId}-${isolationId}`
            );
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
        const sandboxContainerKey = worktreePath ? `${workspaceId}-wt-${isolationId}` : workspaceId;
        const sandboxExecutor: ShellCommandExecutor = async (command, args, opts) => {
          if (!worktreePath)
            throw new Error('AGENT_ISOLATION_REQUIRED: commands require an isolated Git worktree');
          if (containsProtectedContent)
            throw new Error(
              'AGENT_PROTECTED_CONTEXT: commands require a workspace snapshot without protected files or recognized secrets'
            );
          const containerId = await dockerManager.ensureWorkspaceContainer(
            sandboxContainerKey,
            executionRoot
          );
          isolatedContainerId = containerId;
          const requestedCwd = opts?.cwd
            ? assertWorkspacePath(executionRoot, opts.cwd)
            : executionRoot;
          const containerCwd = toContainerCwd(executionRoot, requestedCwd);
          const execResult = await processManager.execCommand(containerId, [command, ...args], {
            workspaceId: sandboxContainerKey,
            cwd: containerCwd,
            timeoutMs: opts?.timeoutMs ?? 60000,
          });
          return {
            stdout: execResult.stdout,
            stderr: execResult.stderr,
            exitCode: execResult.exitCode,
          };
        };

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
            if (worktreePath && baseRevision) {
              try {
                await execFileAsync('git', ['cat-file', '-e', baseRevision + ':' + relPath], {
                  cwd: executionRoot,
                });
              } catch {
                originalExists = false;
              }
              if (originalExists)
                originalContent = (
                  await execFileAsync('git', ['show', baseRevision + ':' + relPath], {
                    cwd: executionRoot,
                    maxBuffer: 16 * 1024 * 1024,
                  })
                ).stdout;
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

              await execFileAsync('git', ['--literal-pathspecs', 'add', '-N', '--', relPath], {
                cwd: executionRoot,
              }).catch(() => {});

              patch = await worktreeManager.generatePatch(executionRoot, baseRevision, relPath);
              hunks = extractPatchHunkIds(patch);
            }

            const changeSetId = crypto.randomUUID();
            const createdAt = Date.now();
            pendingChangeSets.set(changeSetId, {
              id: changeSetId,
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
            });

            writeProgress({
              taskId,
              runId,
              state: 'AWAITING_APPROVAL',
              stepName: 'Diff Review',
              message: `Proposed modifications to ${targetPath}`,
              percentage: 70,
              diffData: {
                changeSetId,
                filePath: relPath,
                originalContent,
                originalExists,
                createdAt,
                modifiedContent: content,
                ...(patch ? { patch } : {}),
                ...(baseRevision ? { baseRevision } : {}),
                changedFiles: [relPath],
                ...(hunks && hunks.length > 0 ? { hunks } : {}),
              },
            });

            return `File modification staged for ${targetPath}. Side-by-side diff awaiting human review before saving to disk.`;
          },
        };

        const toolRegistry = new ToolRegistry();
        toolRegistry.register(readFileTool);
        toolRegistry.register(stagingWriteFileTool);
        toolRegistry.register(listDirTool);
        toolRegistry.register(runCommandTool);
        toolRegistry.register(runTestsTool);

        // Wire TestRunner validation when workspace has a runnable JS test suite
        let validateTask: (() => Promise<{ passed: boolean; failedSpecs: any[] }>) | undefined;
        try {
          const pkgRaw = await fs.readFile(path.join(executionRoot, 'package.json'), 'utf8');
          const pkg = JSON.parse(pkgRaw);
          const deps = { ...pkg.dependencies, ...pkg.devDependencies };
          const hasTestRunner = Boolean(deps['vitest'] || deps['jest'] || deps['mocha']);
          if (hasTestRunner && worktreePath && !containsProtectedContent) {
            const runner = new TestRunner(processManager);
            validateTask = async () => {
              const containerId = await dockerManager.ensureWorkspaceContainer(
                sandboxContainerKey,
                executionRoot
              );
              isolatedContainerId = containerId;
              return runner.runTests(containerId, '/workspace');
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
        });

        const result = await orchestrator.runTask(body.prompt, attachedImage);

        writeProgress({
          taskId,
          runId,
          state: 'SUCCESS',
          stepName: 'Task Complete',
          message: redactSecrets(result) || 'Agent completed task successfully.',
          percentage: 100,
        });
      } catch (err: any) {
        writeProgress({
          taskId,
          runId,
          state: 'FAILED',
          stepName: 'Execution Error',
          message: redactSecrets(err?.message || String(err)),
          percentage: 100,
        });
      } finally {
        if (isolatedContainerId)
          await dockerManager.removeContainer(isolatedContainerId).catch(() => {});
        if (worktreeManager && worktreePath) {
          await worktreeManager.removeWorktree(worktreePath).catch(() => {});
          await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => {});
        }
        res.end();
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
        const pending = pendingChangeSets.get(id);
        if (pending?.workspaceRoot === workspaceRoot) {
          try {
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

            if (result.status === 'unavailable') {
              res.writeHead(409, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  ok: false,
                  success: false,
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
                filePath: pending.filePath,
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
        const { workspaceRoot: _root, ...review } = pending;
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
                  children: await buildTree(path.join(currentPath, item.name), itemRelativePath),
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
            res.writeHead(500);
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
              await fs.mkdir(safePath, { recursive: true });
            } else {
              // Check if directory exists, if not create it
              await fs.mkdir(path.dirname(safePath), { recursive: true });
              await fs.writeFile(safePath, '', 'utf8');
            }
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true }));
          } catch (e: any) {
            res.writeHead(500);
            res.end(JSON.stringify({ ok: false, error: e.message }));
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
}

export function createPairingServer(
  tokenManager: TokenManager = new TokenManager(),
  deps?: PairingServerDependencies
): http.Server {
  const handler = createPairingRequestHandler(tokenManager, deps);
  return http.createServer(handler);
}
