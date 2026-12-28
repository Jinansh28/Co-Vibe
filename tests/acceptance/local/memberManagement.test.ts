import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, until, type Fixture, type Identity } from '../fixture.ts';
import { ACCESS_DENIED, connectionStatus, openRoom } from '../roomClient.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 45_000, hookTimeout: 45_000 });

/** Simulated: the real Worker and room in the local engine, with a fake Supabase. */
describe('SIMULATED: the owner manages members in the product', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let alice: Identity;
  let bob: Identity;
  let carol: Identity;
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    alice = await fixture.identity('Alice');
    bob = await fixture.identity('Bob');
    carol = await fixture.identity('Carol');
  });
  afterEach(() => worker.supabase.recover());
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  /** Alice owns the project, and Bob joined it with the code. */
  async function setup(label: string) {
    const project = await fixture.project(alice, label);
    const workspaceId = await fixture.workspace(alice, project.id);
    await fixture.join(bob, project.joinCode);
    const base = `/api/v1/projects/${project.id}`;
    const role = async () =>
      (await fixture.rows('project_members', { project_id: project.id })).find(
        (row) => row.id === memberId
      )?.role;
    const list = async (actor: Identity) =>
      (
        (await (await fixture.request(actor, base + '/members')).json()) as {
          members: Array<{ id: string; role: string }>;
        }
      ).members;
    const memberId = (await list(alice)).find((member) => member.role === 'editor')!.id;
    return {
      projectId: project.id,
      joinCode: project.joinCode,
      workspaceId,
      role,
      list,
      code: async () => (await fixture.rows('projects', { id: project.id }))[0].join_code,
      setRole: (role: string, by = alice) =>
        fixture.post(by, `${base}/members/${memberId}`, { role }, 'PATCH'),
      remove: (by = alice) =>
        fixture.request(by, `${base}/members/${memberId}`, { method: 'DELETE' }),
      open: (actor: Identity) => openRoom(fixture, actor, workspaceId),
      tryJoin: async (actor: Identity, joinCode: string) =>
        (await fixture.post(actor, '/api/v1/projects/join', { joinCode })).status,
    };
  }

  it('moves an open page to its new role without waiting for an edit', async () => {
    const team = await setup('roles');
    const owner = await team.open(alice);
    const editor = await team.open(bob);
    editor.insert('<as an editor>');
    await until('the edit to arrive', () => owner.text().includes('<as an editor>'));

    expect((await team.setRole('viewer')).status).toBe(200);
    await until('the editor to be told', () => editor.closed);
    expect(editor.closed!.code).toBe(ACCESS_DENIED);

    const viewer = await team.open(bob);
    expect(viewer.text()).toBe(owner.text());
    owner.insert('<while Bob reads>');
    await until('the viewer to keep reading', () => viewer.text().includes('<while Bob reads>'));

    // The viewer types nothing here, so only the change itself can end this connection.
    expect((await team.setRole('editor')).status).toBe(200);
    await until('the viewer to be told', () => viewer.closed);
    const again = await team.open(bob);
    again.insert('<as an editor again>');
    await until('the promoted edit', () => owner.text().includes('<as an editor again>'));
    expect(owner.closed).toBeUndefined();
    again.close();
    owner.close();
  });

  it('removes a connected member from everything, also with the code that they know', async () => {
    const team = await setup('removal');
    const owner = await team.open(alice);
    const tabs = [await team.open(bob), await team.open(bob)];
    const response = await team.remove();
    expect(response.status).toBe(200);
    const { joinCode } = (await response.json()) as { joinCode: string };
    await until('every tab to be closed', () => tabs.every((tab) => tab.closed));
    expect(tabs.map((tab) => tab.closed!.code)).toEqual([ACCESS_DENIED, ACCESS_DENIED]);

    owner.insert('<private>');
    await owner.settled();
    expect(tabs.some((tab) => tab.received('<private>'))).toBe(false);
    expect(await connectionStatus(fixture, bob, team.workspaceId)).toBe(403);
    for (const path of ['', '/members', '/workspaces'])
      expect((await fixture.request(bob, `/api/v1/projects/${team.projectId}${path}`)).status).toBe(
        403
      );

    expect(await team.tryJoin(bob, team.joinCode)).toBe(404);
    expect(await team.list(alice)).toHaveLength(1);
    expect(joinCode).toBe(await team.code());
    expect(await team.tryJoin(bob, joinCode)).toBe(201);
    const back = await team.open(bob);
    expect(back.text()).toContain('<private>');
    back.close();
    owner.close();
  });

  it('lets nobody else find or change the members', async () => {
    const team = await setup('strangers');
    for (const stranger of [carol, bob]) {
      expect((await team.setRole('viewer', stranger)).status).toBe(403);
      expect((await team.remove(stranger)).status).toBe(403);
    }
    expect(
      (await fixture.request(carol, `/api/v1/projects/${team.projectId}/members`)).status
    ).toBe(403);
    expect(await connectionStatus(fixture, carol, team.workspaceId)).toBe(403);
    expect(await team.role()).toBe('editor');
    expect(await team.code()).toBe(team.joinCode);
  });

  it('adds a person once if two joins overlap (BUG-078)', async () => {
    const team = await setup('double');
    let first = 0;
    worker.supabase.interrupt('project_members', 'POST', async () => {
      first = await team.tryJoin(carol, team.joinCode);
    });
    expect(await team.tryJoin(carol, team.joinCode)).toBe(409);
    expect(first).toBe(201);
    expect(await team.list(alice)).toHaveLength(3);
  });

  it('undoes a join that began with the old code before a removal', async () => {
    const team = await setup('race');
    let removal = 0;
    worker.supabase.interrupt('project_members', 'POST', async () => {
      removal = (await team.remove()).status;
    });
    expect(await team.tryJoin(carol, team.joinCode)).toBe(404);
    expect(removal).toBe(200);
    expect(await team.list(alice)).toHaveLength(1);
    expect(await connectionStatus(fixture, carol, team.workspaceId)).toBe(403);
  });

  it('keeps an owner who became one after the page was loaded', async () => {
    const team = await setup('ownership');
    const promote = () => fixture.setRole(bob, team.projectId, 'owner');
    worker.supabase.interrupt('project_members', 'DELETE', promote);
    expect((await team.remove()).status).toBe(404);
    expect(await team.role()).toBe('owner');
  });

  it('reports a change that the database did not save, and leaves no removed person a way in', async () => {
    const team = await setup('failures');
    worker.supabase.fail('project_members', ['PATCH']);
    expect((await team.setRole('viewer')).status).toBe(503);
    worker.supabase.recover();
    expect(await team.role()).toBe('editor');

    // The code could not be replaced, so nobody is removed.
    worker.supabase.fail('projects', ['PATCH']);
    expect((await team.remove()).status).toBe(503);
    worker.supabase.recover();
    expect([await team.role(), await team.code()]).toEqual(['editor', team.joinCode]);

    // The code was replaced and the removal failed. A second attempt completes it.
    worker.supabase.fail('project_members', ['DELETE']);
    expect((await team.remove()).status).toBe(503);
    worker.supabase.recover();
    expect(await team.role()).toBe('editor');
    expect(await team.code()).not.toBe(team.joinCode);

    // The removal was saved, and only its answer was lost.
    worker.supabase.fail('project_members', ['DELETE'], 'answer-lost');
    expect((await team.remove()).status).toBe(504);
    worker.supabase.recover();
    expect(await team.role()).toBeUndefined();
    expect(await team.tryJoin(bob, team.joinCode)).toBe(404);
  });

  it('refuses to answer while membership cannot be read', async () => {
    const team = await setup('outage');
    worker.supabase.fail('project_members', ['GET']);
    expect((await team.remove()).status).toBe(503);
    expect((await team.setRole('viewer')).status).toBe(503);
    worker.supabase.recover();
    expect(await team.role()).toBe('editor');
  });

  it('keeps the room signal out of reach of clients', async () => {
    const team = await setup('signal');
    const editor = await team.open(bob);
    for (const path of [
      '/internal/member-changed',
      `/api/v1/workspaces/${team.workspaceId}/room/internal/member-changed`,
      `/api/v1/workspaces/${team.workspaceId}/internal/member-changed`,
    ]) {
      const response = await fixture.post(carol, path, { userId: bob.id });
      expect(response.status).toBe(404);
    }
    editor.insert('<still here>');
    await editor.settled();
    expect(editor.closed).toBeUndefined();
    editor.close();
  });
});
