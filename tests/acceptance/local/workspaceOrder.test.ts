import { afterEach, expect, it } from 'vitest';
import { getProjectService } from '../../../apps/api/src/services/projectService.ts';
import { FAKE_SECRET_KEY, startFakeSupabase, type FakeSupabase } from './fakeSupabase.ts';

let supabase: FakeSupabase;
afterEach(() => supabase.stop());

it('SIMULATED: lists the oldest workspace first, in whatever order the database returns them (BUG-049)', async () => {
  supabase = await startFakeSupabase();
  const service = getProjectService({
    SUPABASE_URL: supabase.url,
    SUPABASE_SERVICE_ROLE_KEY: FAKE_SECRET_KEY,
  } as never);
  const person = '5b3a1c9e-0d4f-4c1b-9a57-2f6f0d7b8c11';
  await service.getOrCreateUser(person, 'person@example.invalid');
  const { project } = await service.createProject(person, 'person@example.invalid', {
    name: 'Shared',
  });
  for (const name of ['first', 'second'])
    await service.createWorkspace(project.id, person, { name });

  // PostgreSQL promises no order without ORDER BY. An updated row usually moves behind the others.
  const { workspaces } = supabase.tables;
  workspaces[0].created_at = '2026-12-25T01:00:00.000000+00:00';
  workspaces[1].created_at = '2026-12-25T01:00:00.001000+00:00';
  const names = async () => {
    const list = await service.listWorkspaces(project.id, person);
    return list.status === 'ok' && list.workspaces.map((workspace) => workspace.name);
  };
  expect(await names()).toEqual(['first', 'second']);
  workspaces.reverse();
  expect(await names()).toEqual(['first', 'second']);
});
