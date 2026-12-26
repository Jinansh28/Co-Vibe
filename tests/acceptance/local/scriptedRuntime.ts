import { createRequire } from 'node:module';
import path from 'node:path';
import {
  RUNTIME_PROTOCOL_HEADER,
  RUNTIME_PROTOCOL_VERSION,
} from '../../../packages/protocol/src/index.js';
import { TokenManager } from '../../../apps/runtime/src/auth/tokenManager.js';
import { rootDir } from '../../../scripts/lib/guard.ts';
import { until, type Fixture, type Identity } from '../fixture.ts';

const apiRequire = createRequire(path.join(rootDir, 'apps/api/package.json'));
const wranglerRequire = createRequire(apiRequire.resolve('wrangler/package.json'));
const { WebSocket } = createRequire(wranglerRequire.resolve('miniflare'))('ws');

/** What a current runtime sends with each request. */
export const PROTOCOL = { [RUNTIME_PROTOCOL_HEADER]: String(RUNTIME_PROTOCOL_VERSION) };

export interface Received {
  requestId: string;
  method: string;
  params: Record<string, any>;
}

/** Opens a runtime connection over the network. Resolves with the HTTP status of the upgrade. */
export async function connect(api: string, token?: string) {
  const url = new URL('/ws/runtime', api.replace(/^http/, 'ws'));
  if (token !== undefined) url.searchParams.set('token', token);
  const socket = new WebSocket(url);
  const received: Received[] = [];
  const pongs: unknown[] = [];
  let closed: { code: number; reason: string } | undefined;
  socket.on('message', (data: Buffer) => {
    const message = JSON.parse(data.toString());
    if (message.type === 'rpc.request') received.push(message);
    else pongs.push(message);
  });
  socket.on('close', (code: number, reason: Buffer) => {
    closed = { code, reason: reason.toString() };
  });
  socket.on('error', () => {});
  const status = await new Promise<number>((resolve, reject) => {
    socket.once('open', () => resolve(101));
    socket.once('unexpected-response', (_request: unknown, response: any) => {
      response.resume();
      socket.terminate();
      resolve(response.statusCode);
    });
    setTimeout(() => reject(new Error('The runtime connection got no answer')), 15_000).unref();
  });
  const send = (message: object) => socket.send(JSON.stringify(message));
  return {
    status,
    received,
    pongs,
    get closed() {
      return closed;
    },
    /** Waits until the Worker has delivered this many requests. */
    requests: (count: number) =>
      until(`${count} requests to reach the runtime`, () => received.length >= count),
    answer: (requestId: string, result: unknown) =>
      send({ type: 'rpc.response', requestId, ok: true, result }),
    refuse: (requestId: string, error: object) =>
      send({ type: 'rpc.response', requestId, ok: false, error }),
    ping: () => send({ type: 'ping', id: 'ping-test', timestamp: Date.now() }),
    close: () => socket.close(),
    /** Ends the connection as a lost network or a killed process does. */
    drop: () => socket.terminate(),
  };
}
export type RuntimeSocket = Awaited<ReturnType<typeof connect>>;

/**
 * Pairs a runtime with the real protocol. Its connections then answer only what the test says,
 * so a test can choose the order of answers and the moment of a failure.
 */
export async function pairScriptedRuntime(fixture: Fixture, actor: Identity, workspaceId: string) {
  const identity = new TokenManager();
  const issued = await fixture.post(
    actor,
    `/api/v1/workspaces/${workspaceId}/runtime/pairing`,
    identity.getIdentity()
  );
  if (!issued.ok) throw new Error(`Pairing challenge returned HTTP ${issued.status}`);
  const { challengeId, code } = (await issued.json()) as { challengeId: string; code: string };
  const challenge = { challengeId, workspaceId, code };
  const exchange = await fetch(fixture.api + '/api/v1/runtime/pairing/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...PROTOCOL },
    body: JSON.stringify({ ...challenge, proof: identity.signPairingProof(challenge) }),
  });
  if (!exchange.ok) throw new Error(`Pairing exchange returned HTTP ${exchange.status}`);
  const { token } = (await exchange.json()) as { token: string };
  return { token, connect: () => connect(fixture.api, token) };
}
