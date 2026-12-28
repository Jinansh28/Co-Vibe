import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sign } from 'hono/jwt';
import app from '../src/index.js';
import { inMemoryAuditService } from '../src/services/auditService.js';
import { projectService } from '../src/services/projectService.js';

const SECRET = 'dev-secret-key-change-in-prod';
type Person = 'owner' | 'editor' | 'viewer' | 'outsider';
type Member = { id: string; name: string; role: string; isYou: boolean; email?: string };

describe('Project member management', () => {
  const tokens = {} as Record<Person, string>;
  let projectId: string;
  let joinCode: string;
  let ids: Record<string, string>;

  const call = (person: Person, method: string, path: string, body?: unknown) =>
    app.request('/api/v1/projects' + path, {
      method,
      headers: { Authorization: `Bearer ${tokens[person]}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const members = async (person: Person = 'owner') =>
    ((await (await call(person, 'GET', `/${projectId}/members`)).json()) as { members: Member[] })
      .members;
  const setRole = (person: Person, target: string, role: unknown) =>
    call(person, 'PATCH', `/${projectId}/members/${ids[target]}`, { role });
  const remove = (person: Person, target: string) =>
    call(person, 'DELETE', `/${projectId}/members/${ids[target]}`);

  beforeEach(async () => {
    projectService.reset();
    inMemoryAuditService.reset();
    const exp = Math.floor(Date.now() / 1000) + 3600;
    for (const person of ['owner', 'editor', 'viewer', 'outsider'] as const)
      tokens[person] = await sign(
        { sub: `usr_${person}`, email: `${person}@co-vibe.dev`, exp },
        SECRET,
        'HS256'
      );
    const created = await call('owner', 'POST', '', { name: 'Team' });
    ({
      project: { id: projectId, joinCode },
    } = (await created.json()) as { project: { id: string; joinCode: string } });
    for (const role of ['editor', 'viewer'] as const)
      await projectService.addMember(projectId, `usr_${role}`, `${role}@co-vibe.dev`, role);
    ids = Object.fromEntries((await members()).map(({ id, role }) => [role, id]));
  });

  it('shows every member who has access, and email addresses to the owner only', async () => {
    const seen = await members('owner');
    expect(seen.map(({ name, role, isYou }) => [name, role, isYou])).toEqual([
      ['owner', 'owner', true],
      ['editor', 'editor', false],
      ['viewer', 'viewer', false],
    ]);
    expect(seen.map(({ email }) => email)).toEqual([
      'owner@co-vibe.dev',
      'editor@co-vibe.dev',
      'viewer@co-vibe.dev',
    ]);
    for (const person of ['editor', 'viewer'] as const) {
      const response = await call(person, 'GET', `/${projectId}/members`);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const text = await response.text();
      expect(JSON.parse(text).members).toHaveLength(3);
      expect(text).not.toContain('@co-vibe.dev');
      expect(text).not.toContain('usr_');
    }
  });

  it('tells an outsider nothing, not even whether the project exists', async () => {
    const real = await call('outsider', 'GET', `/${projectId}/members`);
    const invented = await call('outsider', 'GET', `/${crypto.randomUUID()}/members`);
    expect([real.status, invented.status]).toEqual([403, 403]);
    expect(await real.text()).toBe(await invented.text());
    expect((await app.request(`/api/v1/projects/${projectId}/members`)).status).toBe(401);
  });

  it('lets the owner change a role in both directions', async () => {
    expect((await setRole('owner', 'editor', 'viewer')).status).toBe(200);
    expect((await setRole('owner', 'viewer', 'editor')).status).toBe(200);
    const roles = Object.fromEntries((await members()).map(({ id, role }) => [id, role]));
    expect(roles).toEqual({
      [ids.owner]: 'owner',
      [ids.editor]: 'viewer',
      [ids.viewer]: 'editor',
    });
  });

  it.each(['editor', 'viewer', 'outsider'] as const)(
    'refuses every change by an %s',
    async (by) => {
      const before = await members();
      for (const target of ['owner', 'editor', 'viewer']) {
        expect((await setRole(by, target, 'editor')).status).toBe(403);
        expect((await remove(by, target)).status).toBe(403);
      }
      expect(await members()).toEqual(before);
      const own = (await (await call('owner', 'GET', `/${projectId}`)).json()) as any;
      expect(own.project.joinCode).toBe(joinCode);
    }
  );

  it('never changes or removes the owner, and never makes a second one', async () => {
    expect((await setRole('owner', 'owner', 'viewer')).status).toBe(409);
    expect((await remove('owner', 'owner')).status).toBe(409);
    for (const role of ['owner', 'admin', '', null, undefined])
      expect((await setRole('owner', 'editor', role)).status).toBe(400);
    expect((await members()).map(({ role }) => role)).toEqual(['owner', 'editor', 'viewer']);
  });

  it('removes a member at once and replaces the code that they know', async () => {
    const response = await remove('owner', 'editor');
    expect(response.status).toBe(200);
    const { joinCode: replaced } = (await response.json()) as { joinCode: string };
    expect(replaced).toMatch(/^[A-Z0-9]{10}$/);
    expect(replaced).not.toBe(joinCode);

    expect((await call('editor', 'GET', `/${projectId}`)).status).toBe(403);
    expect((await call('editor', 'GET', `/${projectId}/members`)).status).toBe(403);
    expect(await (await call('editor', 'GET', '')).json()).toEqual({ projects: [] });
    expect((await call('editor', 'POST', '/join', { joinCode })).status).toBe(404);
    expect((await remove('owner', 'editor')).status).toBe(404);

    // The owner can invite the person again.
    const again = await call('editor', 'POST', '/join', { joinCode: replaced });
    expect(again.status).toBe(201);
    expect((await call('editor', 'GET', `/${projectId}`)).status).toBe(200);
  });

  it('lets only the owner replace the collaboration code, and removes nobody', async () => {
    const replace = (person: Person) => call(person, 'POST', `/${projectId}/join-code`);
    for (const person of ['editor', 'viewer', 'outsider'] as const) {
      const refused = await replace(person);
      expect(refused.status).toBe(403);
      expect(await refused.text()).not.toContain(joinCode);
    }
    expect((await call('outsider', 'POST', '/join', { joinCode })).status).toBe(201);
    const answer = await replace('owner');
    expect(answer.headers.get('Cache-Control')).toBe('private, no-store');
    const { joinCode: replaced } = (await answer.json()) as { joinCode: string };
    expect(replaced).toMatch(/^[A-Z0-9]{10}$/);
    expect(replaced).not.toBe(joinCode);
    expect(await members()).toHaveLength(4);
    tokens.outsider = await sign(
      { sub: 'usr_late', email: 'late@co-vibe.dev', exp: Math.floor(Date.now() / 1000) + 3600 },
      SECRET,
      'HS256'
    );
    expect((await call('outsider', 'POST', '/join', { joinCode })).status).toBe(404);
    expect((await call('outsider', 'POST', '/join', { joinCode: replaced })).status).toBe(201);
    expect((await call('owner', 'POST', '/not-an-id/join-code')).status).toBe(400);
  });

  it('does not reach a member of another project', async () => {
    const other = (await (await call('outsider', 'POST', '', { name: 'Other' })).json()) as any;
    for (const [method, body] of [['PATCH', { role: 'viewer' }], ['DELETE']] as const) {
      // Each person owns only one of the two projects.
      const own = await call(
        'outsider',
        method,
        `/${other.project.id}/members/${ids.editor}`,
        body
      );
      expect(own.status).toBe(404);
      const foreign = await call(
        'owner',
        method,
        `/${other.project.id}/members/${other.member.id}`,
        body
      );
      expect(foreign.status).toBe(403);
    }
    expect(await members()).toHaveLength(3);
  });

  it('refuses IDs that are not IDs', async () => {
    expect((await call('owner', 'GET', '/nope/members')).status).toBe(400);
    expect((await call('owner', 'DELETE', `/${projectId}/members/nope`)).status).toBe(400);
  });

  it('records who changed what', async () => {
    const log = vi.spyOn(inMemoryAuditService, 'logEvent');
    await setRole('owner', 'editor', 'viewer');
    await remove('owner', 'viewer');
    await remove('editor', 'viewer');
    await call('owner', 'POST', `/${projectId}/join-code`);
    expect(log.mock.calls.map(([event]) => event)).toEqual([
      expect.objectContaining({
        userId: 'usr_owner',
        eventType: 'project.member_role_changed',
        targetType: 'project_member',
        targetId: ids.editor,
        projectId,
      }),
      expect.objectContaining({ eventType: 'project.member_removed', targetId: ids.viewer }),
      expect.objectContaining({ eventType: 'project.join_code_replaced', targetId: projectId }),
    ]);
    const code = (await projectService.getProject(projectId, 'usr_owner')) as any;
    expect(JSON.stringify(log.mock.calls)).not.toContain(code.project.joinCode);
  });
});
