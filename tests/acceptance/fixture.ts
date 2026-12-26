import { randomBytes, randomUUID } from 'node:crypto';
import { readJournal, startJournal } from '../../scripts/staging/journal.ts';
import {
  adminRequest,
  deleteResource,
  projectName,
  reader,
  recordRemovals,
  testEmail,
  type TestProject,
} from '../../scripts/staging/testResources.ts';

export interface Identity {
  id: string;
  email: string;
  password: string;
  token: string;
}
export interface Project {
  id: string;
  name: string;
  joinCode: string;
}
export type Role = 'owner' | 'editor' | 'viewer';

/** Where scenarios run. Every report line starts with `evidence`, so the two never mix. */
export interface AcceptanceTarget extends TestProject {
  evidence: 'HOSTED' | 'SIMULATED';
  projectRef: string;
  publishableKey: string;
  /** Address of the Worker. */
  api: string;
  /** Local tests may call the Worker's code directly instead of over the network. */
  apiFetch?: typeof fetch;
  journalDir?: string;
  /** One person can own only a few projects. Local tests share one, so they make room here. */
  ownership?: { release(): void; restore(): void };
}

/**
 * Creates disposable accounts, projects and workspaces, and removes exactly those. Each ID is
 * in the journal before the test continues, so an interrupted run can be cleaned up later.
 */
export async function createFixture<T extends AcceptanceTarget>(target: T) {
  const runId = randomBytes(6).toString('hex');
  const journal = startJournal(target.projectRef, runId, target.journalDir);
  const admin = (path: string, init?: RequestInit) => adminRequest(target, path, init);

  async function identity(label: string): Promise<Identity> {
    const email = testEmail(target.identities, runId, label);
    const password = 'Aa1!' + randomBytes(24).toString('base64url');
    // The ID is chosen and recorded first. A lost response then cannot hide the account.
    const chosen = randomUUID();
    journal.planned('user', chosen);
    const response = await admin('/auth/v1/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        id: chosen,
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: 'Release ' + label },
      }),
    });
    if (!response.ok) throw new Error('Test identity creation returned HTTP ' + response.status);
    const data = (await response.json()) as { id?: string; user?: { id?: string } };
    const id = data.id || data.user?.id;
    if (!id) throw new Error('Test identity creation did not return an ID');
    journal.created('user', id);
    const signed = await fetch(target.supabase + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: target.publishableKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(30000),
    });
    if (!signed.ok) throw new Error('Password authentication returned HTTP ' + signed.status);
    const session = (await signed.json()) as { access_token?: string; user?: { id?: string } };
    if (!session.access_token || session.user?.id !== id)
      throw new Error('Sign-in did not confirm the dedicated identity');
    return { id, email, password, token: session.access_token };
  }

  function request(actor: Identity, path: string, init: RequestInit = {}) {
    return (target.apiFetch ?? fetch)(target.api + path, {
      ...init,
      headers: {
        Authorization: 'Bearer ' + actor.token,
        'Content-Type': 'application/json',
        ...init.headers,
      },
      signal: AbortSignal.timeout(30000),
    });
  }
  const post = (actor: Identity, path: string, body: unknown, method = 'POST') =>
    request(actor, path, { method, body: JSON.stringify(body) });

  async function project(actor: Identity, label: string): Promise<Project> {
    target.ownership?.release();
    const response = await post(actor, '/api/v1/projects', { name: projectName(runId, label) });
    if (response.status !== 201)
      throw new Error('Fixture project creation returned HTTP ' + response.status);
    const result = (await response.json()) as { project: Project };
    if (!result.project?.id) throw new Error('Fixture project was not confirmed');
    journal.created('project', result.project.id);
    if (!result.project.joinCode) throw new Error('Fixture project has no join code');
    const stored = await rows('projects', { id: result.project.id });
    if (stored.length !== 1) throw new Error('Project was not persisted in the actual database');
    return result.project;
  }

  async function workspace(actor: Identity, projectId: string) {
    const response = await post(actor, `/api/v1/projects/${projectId}/workspaces`, {
      name: 'Release workspace',
      activeBranch: 'main',
    });
    if (response.status !== 201)
      throw new Error('Fixture workspace creation returned HTTP ' + response.status);
    const data = (await response.json()) as { workspace: { id: string } };
    journal.created('workspace', data.workspace.id);
    return data.workspace.id;
  }

  async function join(actor: Identity, joinCode: string) {
    const response = await post(actor, '/api/v1/projects/join', { joinCode });
    if (response.status !== 201)
      throw new Error('Joining the fixture project returned HTTP ' + response.status);
  }

  /** Rows as the database holds them, read with the server key. */
  async function rows(table: string, match: Record<string, string>): Promise<any[]> {
    const filter = Object.entries(match)
      .map(([column, value]) => `&${column}=eq.${encodeURIComponent(value)}`)
      .join('');
    const response = await admin(`/rest/v1/${table}?select=*${filter}`);
    if (!response.ok) throw new Error(`Reading ${table} returned HTTP ${response.status}`);
    return (await response.json()) as any[];
  }

  async function profileId(actor: Identity): Promise<string> {
    const found = await rows('users', { auth_user_id: actor.id });
    if (found.length !== 1) throw new Error('Fixture user mapping was not unique');
    return found[0].id;
  }

  /** Changes the table directly, as an administrator would. Nothing notifies the Worker. */
  async function changeMember(
    actor: Identity,
    projectId: string,
    method: 'PATCH' | 'DELETE' | 'POST',
    role?: Role
  ) {
    const userId = await profileId(actor);
    const filter =
      method === 'POST'
        ? ''
        : `?project_id=eq.${encodeURIComponent(projectId)}&user_id=eq.${encodeURIComponent(userId)}`;
    const response = await admin('/rest/v1/project_members' + filter, {
      method,
      headers: { Prefer: 'return=representation' },
      body:
        method === 'DELETE'
          ? undefined
          : JSON.stringify(
              method === 'POST' ? { project_id: projectId, user_id: userId, role } : { role }
            ),
    });
    if (!response.ok || ((await response.json()) as unknown[]).length !== 1)
      throw new Error('Fixture membership change was not confirmed');
  }

  async function cleanup() {
    target.ownership?.restore();
    const run = readJournal(journal.file);
    let failures = 0;
    for (const resource of run.leftovers.filter((item) => item.kind === 'user')) {
      // Deleting an account also deletes its projects and their workspaces.
      await deleteResource(target, run, resource).catch(() => failures++);
    }
    const remaining = await recordRemovals(reader(target), run).catch(() => run.leftovers);
    if (failures || remaining.length)
      throw new Error(
        `Cleanup was not confirmed for ${remaining.length || failures} test resources. ` +
          'Their IDs are in the test journal'
      );
  }

  return {
    target,
    runId,
    journalFile: journal.file,
    /** Read each time, because a local restart changes the address. */
    get api() {
      return target.api;
    },
    admin,
    identity,
    project,
    workspace,
    join,
    request,
    post,
    rows,
    cleanup,
    setRole: (actor: Identity, projectId: string, role: Role) =>
      changeMember(actor, projectId, 'PATCH', role),
    setViewer: (actor: Identity, projectId: string) =>
      changeMember(actor, projectId, 'PATCH', 'viewer'),
    removeMember: (actor: Identity, projectId: string) => changeMember(actor, projectId, 'DELETE'),
    addMember: (actor: Identity, projectId: string, role: Role) =>
      changeMember(actor, projectId, 'POST', role),
    report: (name: string, text: string) => console.log(`${target.evidence}_${name}: ${text}`),
  };
}

export type Fixture = Awaited<ReturnType<typeof createFixture>>;

export async function until(what: string, check: () => unknown, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
