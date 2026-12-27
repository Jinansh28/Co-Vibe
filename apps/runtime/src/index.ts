import type { Server } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { TokenManager } from './auth/tokenManager.js';
import { createPairingServer, applyChangeSetInWorkspace } from './server/pairingServer.js';
import { WorkerClient, describeStop } from './server/workerClient.js';
import { registerRuntimeRpcHandlers } from './server/runtimeRpcHandlers.js';
import { createRuntimePairing } from './server/runtimePairing.js';
import { DockerManager } from './docker/DockerManager.js';
import { ProcessManager } from './process/ProcessManager.js';

// Automatically load runtime .env if present
for (const envPath of [
  path.resolve(process.cwd(), 'apps/runtime/.env'),
  path.resolve(process.cwd(), '.env'),
]) {
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(envPath);
      break;
    } catch {
      // Ignore env parsing error
    }
  }
}

export const PORT = Number(process.env.RUNTIME_PORT || 7890);

export { TokenManager };
export {
  createPairingServer,
  createPairingRequestHandler,
  applyChangeSetInWorkspace,
} from './server/pairingServer.js';
export {
  WorkerClient,
  RpcHandlerError,
  type WorkerClientOptions,
  type ConnectionState,
  type RpcHandler,
} from './server/workerClient.js';
export {
  registerRuntimeRpcHandlers,
  defaultResolveWorkspaceRoot,
  type RuntimeRpcDependencies,
} from './server/runtimeRpcHandlers.js';
export {
  DockerManager,
  DEFAULT_SANDBOX_IMAGE,
  resolveSandboxImage,
  type CreateContainerOptions,
  type ExecOptions,
  type ExecResult,
} from './docker/DockerManager.js';
export {
  ProcessManager,
  type IProcessManager,
  type ManagedProcess,
  type ProcessExecOptions,
  type ProcessExecResult,
} from './process/ProcessManager.js';
export { StreamBuffer, type StreamBufferOptions } from './process/streamBuffer.js';
export { TestRunner, type TestResult, type FailedSpec } from './process/TestRunner.js';

/** Removes the sandboxes of a server's terminals. */
const stopSandboxes = new WeakMap<Server, () => Promise<void>>();

export function createRuntimeServer(tokenManager?: TokenManager): Server {
  const manager = tokenManager || new TokenManager();
  const dockerManager = new DockerManager();
  const processManager = new ProcessManager(dockerManager);
  const workerUrl = new URL(
    process.env.RUNTIME_SERVER_URL || process.env.WORKER_WS_URL || 'http://localhost:8787'
  );
  if (workerUrl.protocol === 'ws:') workerUrl.protocol = 'http:';
  if (workerUrl.protocol === 'wss:') workerUrl.protocol = 'https:';
  if (
    workerUrl.protocol !== 'https:' &&
    !(
      workerUrl.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(workerUrl.hostname)
    )
  ) {
    throw new Error('Runtime Worker URL must use HTTPS or a local HTTP address');
  }
  const wsUrl = new URL('/ws/runtime', workerUrl);
  wsUrl.protocol = workerUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  const workerClients = new Map<string, WorkerClient>();
  const approvePairing = createRuntimePairing(manager, workerUrl, (grant, token, checkAccess) => {
    workerClients.get(grant.workspaceId)?.disconnect();
    const client = new WorkerClient({ workerUrl: wsUrl.toString(), token, grant, checkAccess });
    registerRuntimeRpcHandlers(client, { dockerManager, processManager });
    client.onStateChange((state) => {
      const reason = state === 'closed' && client.getStopReason();
      if (reason) {
        console.error(describeStop(grant.workspaceId, reason));
        // The site asks only this runtime. Without this it would still show a connection.
        manager.revokePairing(checkAccess);
      }
      if (state === 'closed' && workerClients.get(grant.workspaceId) === client) {
        workerClients.delete(grant.workspaceId);
      }
    });
    workerClients.set(grant.workspaceId, client);
    client.connect();
  });
  const server = createPairingServer(manager, { dockerManager, processManager, approvePairing });
  server.once('close', () => {
    for (const client of workerClients.values()) client.disconnect();
  });
  stopSandboxes.set(server, () => dockerManager.removeStartedContainers());
  return server;
}

if (process.env.NODE_ENV !== 'test') {
  const tokenManager = new TokenManager();
  const server = createRuntimeServer(tokenManager);

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[Runtime Daemon] Listening on http://127.0.0.1:${PORT}`);
    console.log(`[Runtime Daemon] Runtime ID: ${tokenManager.getIdentity().runtimeId}`);
    console.log('[Runtime Daemon] Start pairing from your browser workspace.');
  });

  // Docker would keep the sandboxes running. A second signal ends the runtime at once.
  const stop = () => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, stop);
    const limit = new Promise((resolve) => setTimeout(resolve, 5_000));
    void Promise.race([
      stopSandboxes
        .get(server)?.()
        .catch(() => {}),
      limit,
    ]).finally(() => process.exit(0));
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
}
