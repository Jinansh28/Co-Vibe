import {
  isEntrypoint,
  redact,
  refuseOverride,
  requireVar,
  runCommand,
  selectEnvironment,
} from './lib/guard.ts';
import { loadManifest } from './lib/manifest.ts';
import { checkWorkerHealth } from './staging/tests.ts';

export interface StagingVerificationConfig {
  stagingApiUrl?: string;
  stagingToken?: string;
  stagingNonMemberToken?: string;
  stagingProjectId?: string;
  stagingWorkspaceId?: string;
  runtimeUrl?: string;
}

export interface StagingCheckResult {
  id: 'CF-01' | 'AUTH-01' | 'AUTH-02' | 'CF-02' | 'RT-01';
  status: 'passed' | 'failed' | 'skipped';
  detail: string;
}

export interface StagingVerificationDeps {
  fetchFn?: typeof fetch;
  displayPairingCode?: (code: string) => void;
  createWebSocket?: (url: string) => {
    addEventListener: (event: string, listener: (ev?: any) => void) => void;
    close: () => void;
  };
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function toWsBaseUrl(httpUrl: string): string {
  const parsed = new URL(httpUrl);
  const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${parsed.host}`;
}

async function verifyWebSocketSyncFrame(
  wsUrl: string,
  createWebSocket: NonNullable<StagingVerificationDeps['createWebSocket']>
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const ws = createWebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // ignore close error
      }
      reject(new Error('Timed out waiting for WorkspaceRoom initial SyncStep1 frame'));
    }, 5000);

    ws.addEventListener('message', () => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore close error
      }
      resolve();
    });

    ws.addEventListener('error', (err: unknown) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('WorkspaceRoom WebSocket connection failed'));
    });
  });
}

export async function runStagingVerification(
  config: StagingVerificationConfig,
  deps: StagingVerificationDeps = {}
): Promise<StagingCheckResult[]> {
  const fetchFn = deps.fetchFn ?? fetch;
  const results: StagingCheckResult[] = [];

  if (!config.stagingApiUrl) {
    throw new Error('STAGING_API_URL is required to run staging Worker acceptance checks.');
  }

  const apiBase = normalizeBaseUrl(config.stagingApiUrl);

  // CF-01: GET /api/v1/health -> 200 OK
  try {
    const healthRes = await fetchFn(`${apiBase}/api/v1/health`);
    const body = (await healthRes.json().catch(() => ({}))) as { status?: string };
    if (healthRes.status === 200 && body.status === 'ok') {
      results.push({ id: 'CF-01', status: 'passed', detail: 'GET /api/v1/health -> 200 OK' });
    } else {
      results.push({
        id: 'CF-01',
        status: 'failed',
        detail: `Expected 200 OK with status=ok, got ${healthRes.status}`,
      });
    }
  } catch (err) {
    results.push({
      id: 'CF-01',
      status: 'failed',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // AUTH-01: Unauthenticated /api/v1/projects -> 401
  try {
    const unauthRes = await fetchFn(`${apiBase}/api/v1/projects`);
    if (unauthRes.status === 401) {
      results.push({
        id: 'AUTH-01',
        status: 'passed',
        detail: 'Unauthenticated GET /api/v1/projects -> 401 Unauthorized',
      });
    } else {
      results.push({
        id: 'AUTH-01',
        status: 'failed',
        detail: `Expected 401 Unauthorized, got ${unauthRes.status}`,
      });
    }
  } catch (err) {
    results.push({
      id: 'AUTH-01',
      status: 'failed',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // AUTH-02: Non-member GET /api/v1/projects/:id -> 403
  if (config.stagingNonMemberToken && config.stagingProjectId) {
    try {
      const forbiddenRes = await fetchFn(
        `${apiBase}/api/v1/projects/${encodeURIComponent(config.stagingProjectId)}`,
        {
          headers: { Authorization: `Bearer ${config.stagingNonMemberToken}` },
        }
      );
      if (forbiddenRes.status === 403) {
        results.push({
          id: 'AUTH-02',
          status: 'passed',
          detail: 'Non-member GET /api/v1/projects/:id -> 403 Forbidden',
        });
      } else {
        results.push({
          id: 'AUTH-02',
          status: 'failed',
          detail: `Expected 403 Forbidden, got ${forbiddenRes.status}`,
        });
      }
    } catch (err) {
      results.push({
        id: 'AUTH-02',
        status: 'failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    results.push({
      id: 'AUTH-02',
      status: 'skipped',
      detail: 'Requires STAGING_NON_MEMBER_TOKEN and STAGING_PROJECT_ID',
    });
  }

  // CF-02: WorkspaceRoom WebSocket sync across reconnects
  const wsFactory =
    deps.createWebSocket ??
    (typeof WebSocket !== 'undefined' ? (url: string) => new WebSocket(url) : undefined);

  if (config.stagingToken && config.stagingWorkspaceId && wsFactory) {
    const wsUrl = `${toWsBaseUrl(apiBase)}/api/v1/workspaces/${encodeURIComponent(config.stagingWorkspaceId)}/room?token=${encodeURIComponent(config.stagingToken)}`;
    try {
      await verifyWebSocketSyncFrame(wsUrl, wsFactory);
      await verifyWebSocketSyncFrame(wsUrl, wsFactory);
      results.push({
        id: 'CF-02',
        status: 'passed',
        detail: 'WorkspaceRoom WebSocket sync handshake succeeded across reconnect',
      });
    } catch (err) {
      results.push({
        id: 'CF-02',
        status: 'failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    results.push({
      id: 'CF-02',
      status: 'skipped',
      detail: 'Requires STAGING_TOKEN, STAGING_WORKSPACE_ID, and WebSocket support',
    });
  }

  // RT-01: Runtime 6-digit pairing handshake
  if (
    config.runtimeUrl &&
    config.stagingToken &&
    config.stagingWorkspaceId &&
    deps.displayPairingCode
  ) {
    const rtBase = normalizeBaseUrl(config.runtimeUrl);
    try {
      const status = await fetchFn(`${rtBase}/api/v1/pairing/status`);
      if (!status.ok) throw new Error(`Runtime status failed (${status.status})`);
      const { runtimeId, publicKey } = (await status.json()) as {
        runtimeId?: string;
        publicKey?: string;
      };
      const workspaceId = config.stagingWorkspaceId;
      const challenge = await fetchFn(
        `${apiBase}/api/v1/workspaces/${encodeURIComponent(workspaceId)}/runtime/pairing`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.stagingToken}`,
          },
          body: JSON.stringify({ runtimeId, publicKey }),
        }
      );
      if (!challenge.ok) throw new Error(`Pairing challenge failed (${challenge.status})`);
      const body = (await challenge.json()) as {
        workspaceId?: string;
        challengeId?: string;
        code?: string;
      };
      if (
        body.workspaceId !== workspaceId ||
        !body.challengeId ||
        !body.code ||
        !/^\d{6}$/.test(body.code)
      ) {
        throw new Error('Invalid pairing challenge');
      }
      deps.displayPairingCode(body.code);
      const verified = await fetchFn(`${rtBase}/api/v1/pairing/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId: body.challengeId, workspaceId }),
        signal: AbortSignal.timeout(5 * 60 * 1000),
      });
      if (!verified.ok) throw new Error(`Pairing approval failed (${verified.status})`);
      const verifiedBody = (await verified.json()) as { ok?: boolean; token?: string };
      if (!verifiedBody.ok || !verifiedBody.token) throw new Error('Missing local runtime grant');
      const scopedStatus = await fetchFn(`${rtBase}/api/v1/pairing/status`, {
        headers: { Authorization: `Bearer ${verifiedBody.token}`, 'X-Workspace-Id': workspaceId },
      });
      const scopedBody = (await scopedStatus.json()) as { paired?: boolean };
      if (!scopedStatus.ok || !scopedBody.paired)
        throw new Error('Workspace-scoped pairing status failed');
      results.push({
        id: 'RT-01',
        status: 'passed',
        detail: 'Operator approved a workspace-scoped runtime grant',
      });
    } catch (err) {
      results.push({
        id: 'RT-01',
        status: 'failed',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    results.push({
      id: 'RT-01',
      status: 'skipped',
      detail:
        'Requires RUNTIME_URL, STAGING_TOKEN, STAGING_WORKSPACE_ID and an interactive terminal',
    });
  }

  return results;
}

/** Every setting is required, and a skipped check fails. The addresses come from the manifest. */
async function main() {
  selectEnvironment(process.argv.slice(2), ['staging']);
  const manifest = loadManifest();
  const env = process.env;
  refuseOverride(env, 'STAGING_API_URL', manifest.cloudflare.workerUrl);
  refuseOverride(env, 'RUNTIME_URL', manifest.runtime.endpoint);
  const config = {
    stagingApiUrl: manifest.cloudflare.workerUrl,
    stagingToken: requireVar(env, 'STAGING_TOKEN'),
    stagingNonMemberToken: requireVar(env, 'STAGING_NON_MEMBER_TOKEN'),
    stagingProjectId: requireVar(env, 'STAGING_PROJECT_ID'),
    stagingWorkspaceId: requireVar(env, 'STAGING_WORKSPACE_ID'),
    runtimeUrl: manifest.runtime.endpoint,
  };
  await checkWorkerHealth(manifest, null);
  const results = await runStagingVerification(config, {
    displayPairingCode: process.stdout.isTTY
      ? (code) => process.stdout.write(`Enter ${code} in the runtime terminal to approve RT-01.\n`)
      : undefined,
  });

  for (const r of results) {
    const detail = redact(r.detail, [config.stagingToken, config.stagingNonMemberToken]);
    console.log(`[${r.status.toUpperCase()}] ${r.id}: ${detail}`);
  }
  if (results.some((r) => r.status !== 'passed')) process.exitCode = 1;
}

if (isEntrypoint(import.meta.url)) await runCommand(main);
