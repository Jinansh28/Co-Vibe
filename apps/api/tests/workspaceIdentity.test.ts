import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import { TokenManager } from '../../runtime/src/auth/tokenManager.js';
import app from '../src/index.js';
import { WorkspaceRoom } from '../src/durable-objects/WorkspaceRoom.js';
import { runtimeBridge } from '../src/services/runtimeBridge.js';
import {
  USER_SECRET,
  WORKSPACE_ID,
  installSupabaseStub,
  installWorkerSockets,
  stubEnv,
} from './helpers/supabaseStub.js';

const UPPER = WORKSPACE_ID.toUpperCase();
const MIXED = WORKSPACE_ID.replace('abcdef', 'AbCdEf');
const spellings = [WORKSPACE_ID, UPPER, MIXED];
const malformed = [
  'not-a-uuid',
  WORKSPACE_ID + '0',
  WORKSPACE_ID.slice(1),
  WORKSPACE_ID.replaceAll('-', ''),
  `{${WORKSPACE_ID}}`,
  'urn:uuid:' + WORKSPACE_ID,
  ' ' + WORKSPACE_ID,
  WORKSPACE_ID + '\n',
  WORKSPACE_ID.replace('a', 'g'),
];

describe('One workspace UUID has one identity (BUG-028)', () => {
  let db: ReturnType<typeof installSupabaseStub>;
  let sockets: ReturnType<typeof installWorkerSockets>;
  let rooms: Map<string, { room: WorkspaceRoom; storage: Map<string, unknown> }>;
  let env: ReturnType<typeof stubEnv>;

  beforeEach(() => {
    runtimeBridge.reset();
    db = installSupabaseStub();
    sockets = installWorkerSockets();
    rooms = new Map();
    env = stubEnv({
      WORKSPACE_ROOM: {
        idFromName: (name: string) => name,
        get: (name: string) => {
          let entry = rooms.get(name);
          if (!entry) {
            const storage = new Map<string, unknown>();
            const accepted = new Set<WebSocket>();
            const ctx = {
              blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(),
              storage: {
                get: async (key: string) => storage.get(key),
                put: async (key: string, value: unknown) => void storage.set(key, value),
                delete: async (key: string) => storage.delete(key),
                list: async ({ prefix }: { prefix: string }) =>
                  new Map(Array.from(storage).filter(([key]) => key.startsWith(prefix))),
              },
              acceptWebSocket: (socket: WebSocket) => accepted.add(socket),
              getWebSockets: () => Array.from(accepted),
            };
            entry = { room: new WorkspaceRoom(ctx as unknown as DurableObjectState, {}), storage };
            rooms.set(name, entry);
          }
          return entry.room;
        },
      } as unknown as DurableObjectNamespace,
    });
  });
  afterEach(() => {
    runtimeBridge.reset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const token = (sub = 'owner') =>
    sign({ sub, exp: Math.floor(Date.now() / 1000) + 3600 }, USER_SECRET, 'HS256');
  const connect = async (id: string, user = 'owner') =>
    app.request(
      `/api/v1/workspaces/${encodeURIComponent(id)}/room?token=${await token(user)}`,
      { headers: { Upgrade: 'websocket' } },
      env
    );
  const api = async (id: string, path: string, init: RequestInit = {}) =>
    app.request(
      `/api/v1/workspaces/${encodeURIComponent(id)}${path}`,
      { ...init, headers: { Authorization: 'Bearer ' + (await token()) } },
      env
    );

  it('joins every spelling to one room and one document', async () => {
    for (const id of spellings) expect((await connect(id)).status).toBe(101);
    expect([...rooms.keys()]).toEqual([WORKSPACE_ID]);

    const { room, storage } = rooms.get(WORKSPACE_ID)!;
    const written = new Y.Doc();
    written.getText('src/a.ts').insert(0, 'shared across spellings');
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(written));
    await room.webSocketMessage(
      sockets[0] as unknown as WebSocket,
      encoding.toUint8Array(encoder).slice().buffer
    );

    for (const peer of sockets.slice(1)) {
      const received = new Y.Doc();
      const decoder = decoding.createDecoder(new Uint8Array(peer.sent[peer.sent.length - 1]));
      expect(decoding.readVarUint(decoder)).toBe(0);
      syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), received, null);
      expect(received.getText('src/a.ts').toString()).toBe('shared across spellings');
    }
    expect([...storage.keys()]).toEqual(['docState']);
  });

  it('still authorizes every spelling separately', async () => {
    for (const id of spellings) expect((await connect(id, 'outsider')).status).toBe(403);
    expect(rooms.size).toBe(0);
  });

  it('rejects malformed IDs without creating a room', async () => {
    const identity = new TokenManager().getIdentity();
    for (const id of malformed) {
      expect([id, (await connect(id)).status]).toEqual([id, 400]);
      expect([id, (await api(id, '/status')).status]).toEqual([id, 400]);
      expect([id, (await api(id, '/agent/tasks')).status]).toEqual([id, 400]);
      const pairing = await api(id, '/runtime/pairing', {
        method: 'POST',
        body: JSON.stringify(identity),
      });
      expect([id, pairing.status]).toEqual([id, 400]);
      const exchange = await app.request(
        '/api/v1/runtime/pairing/exchange',
        {
          method: 'POST',
          body: JSON.stringify({
            workspaceId: id,
            challengeId: '018d82aa-a302-7040-93ab-85393eff5e5c',
            code: '123456',
            proof: 'A'.repeat(86),
          }),
        },
        env
      );
      expect([id, exchange.status]).toEqual([id, 400]);
    }
    expect(rooms.size).toBe(0);
  });

  it('pairs and reaches the runtime regardless of the spelling used at each step', async () => {
    const manager = new TokenManager();
    const issued = await api(UPPER, '/runtime/pairing', {
      method: 'POST',
      body: JSON.stringify(manager.getIdentity()),
    });
    expect(issued.status).toBe(200);
    const challenge = (await issued.json()) as {
      challengeId: string;
      workspaceId: string;
      code: string;
    };
    expect(challenge.workspaceId).toBe(WORKSPACE_ID);
    const exchange = await app.request(
      '/api/v1/runtime/pairing/exchange',
      {
        method: 'POST',
        body: JSON.stringify({
          ...challenge,
          workspaceId: MIXED,
          proof: manager.signPairingProof(challenge),
        }),
      },
      env
    );
    expect(exchange.status).toBe(200);
    const { token: grantToken, grant } = (await exchange.json()) as any;
    expect(grant.workspaceId).toBe(WORKSPACE_ID);

    const registered = await app.request(
      '/ws/runtime?token=' + grantToken,
      { headers: { Upgrade: 'websocket' } },
      env
    );
    expect(registered.status).toBe(101);
    const runtime = sockets[sockets.length - 1];
    for (const id of spellings) {
      const pending = api(id, '/status');
      await vi.waitFor(() => expect(runtime.sent).toHaveLength(1));
      const request = JSON.parse(runtime.sent.pop());
      expect(request.workspaceId).toBe(WORKSPACE_ID);
      await runtime.emit('message', {
        data: JSON.stringify({
          type: 'rpc.response',
          requestId: request.requestId,
          ok: true,
          result: { branch: 'main' },
        }),
      });
      expect((await pending).status).toBe(200);
    }
  });

  it('stores agent tasks under the canonical ID', async () => {
    const created = await api(UPPER, '/agent/tasks', {
      method: 'POST',
      body: JSON.stringify({ prompt: 'fixture' }),
    });
    expect(created.status).toBe(201);
    expect(db.writes.find((write) => write.table === 'agent_tasks')?.body.workspace_id).toBe(
      WORKSPACE_ID
    );
  });
});
