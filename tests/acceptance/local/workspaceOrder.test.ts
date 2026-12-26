import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getProjectService,
  InMemoryProjectService,
  type IProjectService,
} from '../../../apps/api/src/services/projectService.ts';
import { FAKE_SECRET_KEY, startFakeSupabase, type FakeSupabase } from './fakeSupabase.ts';

const FIRST = { name: 'Main Workspace', onlyIfNone: true };
const owner = '5b3a1c9e-0d4f-4c1b-9a57-2f6f0d7b8c11';
const editor = '7c2d9b4e-6a1f-4e3d-8b60-1f5e2c3a4d22';

let supabase: FakeSupabase;
let service: IProjectService;
let projectId: string;

async function newProject(target: IProjectService) {
  const { project } = await target.createProject(owner, 'owner@example.invalid', {
    name: 'Shared',
  });
  await target.addMember(project.id, editor, 'editor@example.invalid', 'editor');
  return project.id;
}

const create = async (person: string, input: object = FIRST, target = service) => {
  const result = await target.createWorkspace(projectId, person, input as typeof FIRST);
  if (result.status !== 'ok') throw new Error(result.status);
  return result.workspace;
};

/** The workspace that each of the three lists names first, for each person. */
async function opened(target = service) {
  const ids = new Set<string | undefined>();
  for (const person of [owner, editor]) {
    const list = await target.listWorkspaces(projectId, person);
    const project = await target.getProject(projectId, person);
    const [card] = await target.listUserProjects(person);
    ids.add(list.status === 'ok' ? list.workspaces[0]?.id : list.status);
    ids.add(project.status === 'ok' ? project.workspaces[0]?.id : project.status);
    ids.add(card.activeWorkspaceId);
  }
  return [...ids];
}

describe('SIMULATED: one first workspace per project (BUG-049)', () => {
  beforeEach(async () => {
    supabase = await startFakeSupabase();
    service = getProjectService({
      SUPABASE_URL: supabase.url,
      SUPABASE_SERVICE_ROLE_KEY: FAKE_SECRET_KEY,
    } as never);
    projectId = await newProject(service);
  });
  afterEach(() => supabase.stop());

  it('lists the oldest workspace first, in whatever order the database returns them', async () => {
    for (const name of ['first', 'second']) await create(owner, { name });
    // PostgreSQL promises no order without ORDER BY. An updated row usually moves behind the others.
    const { workspaces } = supabase.tables;
    workspaces[0].created_at = '2026-12-25T01:00:00.000000+00:00';
    workspaces[1].created_at = '2026-12-25T01:00:00.001000+00:00';
    const names = async () => {
      const list = await service.listWorkspaces(projectId, owner);
      return list.status === 'ok' && list.workspaces.map((workspace) => workspace.name);
    };
    expect(await names()).toEqual(['first', 'second']);
    workspaces.reverse();
    expect(await names()).toEqual(['first', 'second']);
  });

  it('creates one workspace for many first visits at the same moment', async () => {
    const people = Array.from({ length: 12 }, (_, index) => (index % 2 ? owner : editor));
    const created = await Promise.all(people.map((person) => create(person)));
    expect(new Set(created.map(({ id }) => id)).size).toBe(1);
    expect(supabase.tables.workspaces).toHaveLength(1);
    expect(await opened()).toEqual([created[0].id]);
  });

  it.each([
    ['another first visit', FIRST],
    ['a website without this fix', { name: 'Main Workspace' }],
  ])('a slow save cannot move people away from the workspace of %s', async (_case, other) => {
    // The owner's request saw no workspace. The other one is saved and opened before it is.
    let theirs = '';
    let openedByThem: unknown;
    supabase.interrupt('workspaces', 'POST', async () => {
      theirs = (await create(editor, other)).id;
      openedByThem = await opened();
    });
    const mine = await create(owner);
    expect(openedByThem).toEqual([theirs]);
    expect(mine.id).toBe(theirs);
    expect(supabase.tables.workspaces).toHaveLength(1);
    expect(await opened()).toEqual([theirs]);
  });

  it('gives a late first visit the workspace that is already there', async () => {
    // Both browsers saw an empty list, but this request arrives after the other one was answered.
    const theirs = await create(editor);
    supabase.tables.workspaces[0].name = 'Renamed';
    const before = structuredClone(supabase.tables.workspaces);
    expect((await create(owner)).id).toBe(theirs.id);
    expect(supabase.tables.workspaces).toEqual(before);
  });

  it('still adds a second workspace for a request that asks for one', async () => {
    const [first, second, third] = [
      await create(owner),
      await create(owner, { name: 'Second' }),
      await create(editor, { name: 'Third' }),
    ];
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    // A clock of another Worker that is behind must not change which one is opened.
    supabase.tables.workspaces[2].created_at = '2020-01-01T00:00:00+00:00';
    expect(await opened()).toEqual([first.id]);
  });

  it('two requests for a further workspace both get their own, also in an empty project', async () => {
    const [a, b] = await Promise.all([create(owner, { name: 'A' }), create(editor, { name: 'B' })]);
    expect([a.name, b.name]).toEqual(['A', 'B']);
    expect(supabase.tables.workspaces.map(({ name }) => name).sort()).toEqual(['A', 'B']);
    expect(await opened()).toHaveLength(1);
  });

  describe('a project from before the fix', () => {
    const legacy = (id: string, created_at: string) => ({
      id,
      project_id: projectId,
      name: `Work in ${id[0]}`,
      active_branch: 'feature',
      created_at,
      updated_at: created_at,
    });
    const older = 'f0000000-1111-4111-8111-111111111111';
    const younger = 'a0000000-1111-4111-8111-111111111111';

    it.each([
      ['a millisecond apart', '2026-12-25T01:00:00+00:00', '2026-12-25T01:00:00.001+00:00', older],
      ['half a second apart', '2026-12-25T01:00:00+00:00', '2026-12-25T01:00:00.5+00:00', older],
      ['at the same time', '2026-12-25T01:00:00+00:00', '2026-12-25T01:00:00+00:00', younger],
    ])('keeps its two workspaces and all lists agree: %s', async (_case, first, second, opens) => {
      supabase.tables.workspaces.push(legacy(younger, second), legacy(older, first));
      const before = structuredClone(supabase.tables.workspaces);
      expect(await opened()).toEqual([opens]);
      expect((await create(owner)).id).toBe(opens);
      expect(supabase.tables.workspaces).toEqual(before);
    });

    it('keeps opening its own workspace after another one is added', async () => {
      supabase.tables.workspaces.push(legacy(older, '2026-12-25T01:00:00+00:00'));
      await create(owner, { name: 'Another' });
      expect(await opened()).toEqual([older]);
    });
  });

  it('uses one ID for a project, however its ID is written', async () => {
    const lower = projectId;
    projectId = lower.toUpperCase();
    const one = await create(owner);
    projectId = lower;
    supabase.tables.workspaces.length = 0;
    expect((await create(owner)).id).toBe(one.id);
    projectId = await newProject(service);
    expect((await create(owner)).id).not.toBe(one.id);
  });

  it('refuses viewers and strangers, also if a workspace exists', async () => {
    const viewer = randomUUID();
    await service.addMember(projectId, viewer, 'viewer@example.invalid', 'viewer');
    for (const existing of [0, 1]) {
      if (existing) await create(owner);
      for (const person of [viewer, randomUUID()])
        expect((await service.createWorkspace(projectId, person, FIRST)).status).toBe('forbidden');
      expect(supabase.tables.workspaces).toHaveLength(existing);
    }
  });

  it('creates nothing while it cannot read whether a workspace exists', async () => {
    const theirs = await create(editor);
    for (const input of [FIRST, { name: 'Another' }]) {
      supabase.fail('workspaces', ['GET']);
      await expect(create(owner, input)).rejects.toThrow();
      supabase.recover();
      expect(supabase.tables.workspaces.map(({ id }) => id)).toEqual([theirs.id]);
    }
  });

  it('repeats a first visit whose answer was lost without a second workspace', async () => {
    supabase.fail('workspaces', ['POST'], 'answer-lost');
    await expect(create(owner)).rejects.toThrow();
    supabase.recover();
    expect(supabase.tables.workspaces).toHaveLength(1);
    expect((await create(owner)).id).toBe(supabase.tables.workspaces[0].id);
    expect(supabase.tables.workspaces).toHaveLength(1);
  });
});

it('the in-memory service for tests follows the same rules (BUG-049)', async () => {
  const memory = new InMemoryProjectService();
  projectId = await newProject(memory);
  const [a, b] = await Promise.all([create(owner, FIRST, memory), create(editor, FIRST, memory)]);
  expect(b.id).toBe(a.id);
  const second = await create(owner, { name: 'Second' }, memory);
  expect(second.id).not.toBe(a.id);
  expect(await opened(memory)).toEqual([a.id]);
});
