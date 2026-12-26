import { vi } from 'vitest';
import type { Env } from '../../src/middleware/auth.js';
import { WorkspaceRoom } from '../../src/durable-objects/workspaceObject.js';

export const USER_SECRET = 'fixture-user-secret-0123456789';
export const RUNTIME_SECRET = 'fixture-runtime-secret-0123456789';
export const WORKSPACE_ID = 'abcdef01-1111-4111-8111-abcdefabcdef';
export const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
/** A second workspace in a second project, with its own memberships. */
export const OTHER_WORKSPACE_ID = 'abcdef02-1111-4111-8111-abcdefabcdef';
export const OTHER_PROJECT_ID = '55555555-5555-4555-8555-555555555555';
export const TASK_ID = '33333333-3333-4333-8333-333333333333';
export const CHANGE_SET_ID = '44444444-4444-4444-8444-444444444444';

type Failure = 'http-500' | 'network';

/** Real supabase-js requests against a stubbed HTTP boundary. IDs match case-insensitively, as in PostgreSQL. */
export function installSupabaseStub() {
  const state = {
    roles: { owner: 'owner', editor: 'editor', viewer: 'viewer' } as Record<string, string>,
    otherRoles: {} as Record<string, string>,
    failing: new Map<string, Failure>(),
    /** Room membership queries so far, with the user IDs each one asked about. */
    roomQueries: [] as string[][],
    /** Awaited around the snapshot a room membership query reads. */
    beforeSnapshot: undefined as undefined | ((query: number) => unknown),
    afterSnapshot: undefined as undefined | ((query: number) => unknown),
    auth: 'ok' as 'ok' | number | 'network',
    writes: [] as Array<{ table: string; body: any }>,
    joinCode: 'JOIN99',
  };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const project = {
    id: PROJECT_ID,
    owner_id: 'owner',
    name: 'Fixture project',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
  const workspace = {
    id: WORKSPACE_ID,
    project_id: PROJECT_ID,
    name: 'Main',
    active_branch: 'main',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };

  /** One SQL statement joins members, users and workspaces, so its roles are one snapshot. */
  async function roomMembers(url: URL) {
    const users = (url.searchParams.get('users.auth_user_id') ?? '')
      .replace(/^in\.\(|\)$/g, '')
      .split(',')
      .map((id) => id.replaceAll('"', ''));
    const query = state.roomQueries.push(users);
    await state.beforeSnapshot?.(query);
    const id = url.searchParams.get('projects.workspaces.id')?.replace(/^eq\./, '');
    const source =
      id === WORKSPACE_ID ? state.roles : id === OTHER_WORKSPACE_ID ? state.otherRoles : {};
    const rows = Object.entries(source)
      .filter(([user]) => users.includes(user))
      .map(([user, role]) => ({
        role,
        users: { auth_user_id: user },
        projects: { workspaces: [{ id }] },
      }));
    await state.afterSnapshot?.(query);
    return json(rows);
  }

  const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === '/auth/v1/user') {
      if (state.auth === 'network') throw new TypeError('fetch failed');
      if (state.auth !== 'ok') return json({ message: 'fixture' }, state.auth);
      const token = request.headers.get('Authorization')!.split('.')[1];
      return json({ id: JSON.parse(atob(token.replace(/-/g, '+').replace(/_/g, '/'))).sub });
    }

    const table = url.pathname.split('/').pop()!;
    const failure = state.failing.get(table) ?? state.failing.get('*');
    if (failure === 'network') throw new TypeError('fetch failed');
    if (failure) return json({ code: 'XX000', message: 'fixture outage' }, 500);

    if (table === 'project_members' && url.searchParams.has('users.auth_user_id'))
      return roomMembers(url);
    const eq = (column: string) =>
      url.searchParams.get(column)?.replace(/^eq\./, '').toLowerCase() ?? '';
    if (request.method !== 'GET') {
      const body = (await request.json()) as Record<string, unknown>;
      state.writes.push({ table, body });
      return json(table === 'workspaces' ? { ...workspace, ...body } : body, 201);
    }
    const members = Object.entries(state.roles).map(([user, role]) => ({
      id: 'member-' + user,
      project_id: PROJECT_ID,
      user_id: user,
      role,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      projects: { ...project, workspaces: [workspace] },
    }));
    switch (table) {
      case 'users':
        return json([{ id: eq('auth_user_id'), auth_user_id: eq('auth_user_id') }]);
      case 'projects': {
        const found =
          eq('id') === PROJECT_ID || url.searchParams.get('join_code') === 'eq.' + state.joinCode;
        return json(
          found ? [{ ...project, project_members: members, workspaces: [workspace] }] : []
        );
      }
      case 'workspaces':
        return json(
          eq('id') === OTHER_WORKSPACE_ID
            ? [{ ...workspace, id: OTHER_WORKSPACE_ID, project_id: OTHER_PROJECT_ID }]
            : eq('id') === WORKSPACE_ID || eq('project_id') === PROJECT_ID
              ? [workspace]
              : []
        );
      case 'project_members':
        if (eq('project_id') === OTHER_PROJECT_ID) {
          const role = state.otherRoles[eq('user_id')];
          return json(role ? [{ role }] : []);
        }
        return json(members.filter((member) => member.user_id === eq('user_id')));
      case 'agent_tasks':
        return json(
          eq('id') === TASK_ID || eq('workspace_id') === WORKSPACE_ID
            ? [
                {
                  id: TASK_ID,
                  workspace_id: WORKSPACE_ID,
                  prompt: 'fixture',
                  status: 'completed',
                  created_at: '2026-01-01T00:00:00Z',
                },
              ]
            : []
        );
      case 'change_sets':
        return json(
          eq('id') === CHANGE_SET_ID
            ? [{ id: CHANGE_SET_ID, task_id: TASK_ID, status: 'pending', changed_files: [] }]
            : []
        );
      default:
        return json([]);
    }
  });
  vi.stubGlobal('fetch', fetchStub);
  return state;
}

export function stubEnv(extra: Partial<Env['Bindings']> = {}): Env['Bindings'] {
  return {
    ENVIRONMENT: 'test',
    SUPABASE_URL: 'https://fixture.supabase.test',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
    SUPABASE_JWT_SECRET: USER_SECRET,
    RUNTIME_JWT_SECRET: RUNTIME_SECRET,
    ALLOWED_ORIGINS: 'https://app.test',
    ...extra,
  };
}

/** Node has no WebSocketPair and rejects 101 responses. Returns the server sockets and a restore function. */
export function installWorkerSockets() {
  const NativeResponse = globalThis.Response;
  const sockets: Array<{
    sent: any[];
    closed?: { code?: number; reason?: string };
    /** Sees every message that the Worker sends. It may throw, as a broken socket does. */
    onSend?: (data: unknown) => void;
    emit(type: string, event: unknown): Promise<void>;
  }> = [];
  class FakeSocket {
    sent: any[] = [];
    closed?: { code?: number; reason?: string };
    onSend?: (data: unknown) => void;
    readyState = 1;
    private attachment: unknown;
    private listeners = new Map<string, Array<(event: any) => unknown>>();
    accept() {}
    send(data: unknown) {
      this.sent.push(data);
      this.onSend?.(data);
    }
    close(code?: number, reason?: string) {
      this.readyState = 3;
      this.closed ??= { code, reason };
    }
    addEventListener(type: string, listener: (event: any) => unknown) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    async emit(type: string, event: unknown) {
      for (const listener of this.listeners.get(type) ?? []) await listener(event);
    }
    serializeAttachment(value: unknown) {
      this.attachment = value;
    }
    deserializeAttachment() {
      return this.attachment;
    }
  }
  vi.stubGlobal(
    'WebSocketPair',
    class {
      0 = new FakeSocket();
      1 = new FakeSocket();
      constructor() {
        sockets.push(this[1]);
      }
    }
  );
  vi.stubGlobal(
    'Response',
    class extends NativeResponse {
      constructor(body?: BodyInit | null, init?: ResponseInit) {
        const upgraded = init?.status === 101;
        super(body, upgraded ? { ...init, status: 200 } : init);
        if (upgraded) Object.defineProperty(this, 'status', { value: 101 });
      }
    }
  );
  return sockets;
}

/** Durable Object rooms by name. Each `restart` drops memory and sockets but keeps storage. */
export function createRoomNamespace(env: () => Env['Bindings']) {
  const rooms = new Map<string, ReturnType<typeof createRoom>>();
  function createRoom(name: string, storage = new Map<string, unknown>()) {
    const accepted = new Set<WebSocket>();
    const alarm = { at: null as number | null };
    const ctx = {
      id: { toString: () => name },
      blockConcurrencyWhile: async (fn: () => Promise<void>) => fn(),
      storage: {
        get: async (key: string) => storage.get(key),
        put: async (key: string, value: unknown) => void storage.set(key, value),
        delete: async (key: string) => storage.delete(key),
        list: async ({ prefix }: { prefix: string }) =>
          new Map(Array.from(storage).filter(([key]) => key.startsWith(prefix))),
        getAlarm: async () => alarm.at,
        setAlarm: async (at: number) => void (alarm.at = at),
      },
      acceptWebSocket: (socket: WebSocket) => {
        accepted.add(socket);
        // Cloudflare calls the object for every event of a socket that it accepted.
        socket.addEventListener?.('message', (event) =>
          entry.room.webSocketMessage(socket, event.data as string)
        );
        socket.addEventListener?.('close', ({ code, reason }) =>
          entry.room.webSocketClose(socket, code, reason, true)
        );
      },
      getWebSockets: () => Array.from(accepted),
    };
    const create = () => new WorkspaceRoom(ctx as unknown as DurableObjectState, env() as never);
    const entry = {
      room: create(),
      storage,
      accepted,
      alarm,
      wake: (): WorkspaceRoom => (entry.room = create()),
    };
    return entry;
  }
  return {
    rooms,
    restart(name: string) {
      rooms.set(name, createRoom(name, rooms.get(name)!.storage));
    },
    binding: {
      idFromName: (name: string) => name,
      get: (name: string) => {
        if (!rooms.has(name)) rooms.set(name, createRoom(name));
        return { fetch: (request: Request) => rooms.get(name)!.room.fetch(request) };
      },
    } as unknown as DurableObjectNamespace,
  };
}
