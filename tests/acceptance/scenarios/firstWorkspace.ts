import assert from 'node:assert/strict';
import type { Page, Route } from '@playwright/test';
import type { Fixture, Identity } from '../fixture.ts';

const WAIT = { timeout: 45_000 };

/**
 * Two people open a new project for the first time at the same moment, in two browsers. The project
 * must get one workspace, and both must work in it, also after they open the project again (BUG-049).
 */
export async function firstWorkspaceScenario(
  fixture: Fixture,
  newPage: () => Promise<Page>
): Promise<void> {
  const people: Array<{ actor: Identity; page: Page; rooms: string[] }> = [];
  for (const label of ['A', 'B']) {
    const actor = await fixture.identity(label);
    const page = await newPage();
    const rooms: string[] = [];
    page.on('websocket', (socket) => {
      const room = /\/api\/v1\/workspaces\/([0-9a-f-]{36})\/room/.exec(socket.url())?.[1];
      if (room) rooms.push(room);
    });
    people.push({ actor, page, rooms });
  }
  const [a, b] = people;
  const project = await fixture.project(a.actor, 'first visit');
  await fixture.join(b.actor, project.joinCode);
  assert.equal((await fixture.rows('workspaces', { project_id: project.id })).length, 0);

  // A browser creates a workspace only after it saw an empty list. Each request waits until the other
  // person's browser sends one too, so both visits really overlap. Nothing is changed or answered here.
  let waiting = 0;
  let release!: () => void;
  const both = new Promise<void>((resolve) => (release = resolve));
  for (const { page } of people)
    await page.route(`**/api/v1/projects/${project.id}/workspaces`, async (route: Route) => {
      if (route.request().method() === 'POST') {
        if (++waiting === 2) release();
        await both;
      }
      await route.continue();
    });

  const button = (page: Page) =>
    page.getByRole('button', { name: `Open workspace for ${project.name}` });
  const meet = async (when: string) => {
    for (const { rooms } of people) rooms.length = 0;
    await Promise.all(people.map(({ page }) => button(page).click(WAIT)));
    await Promise.all(
      people.map(({ page }) =>
        page
          .getByRole('button', { name: 'View active collaborators, 2 connected' })
          .waitFor(WAIT)
          .catch(() => {
            const same = a.rooms.at(-1) === b.rooms.at(-1);
            assert.fail(`${when}: they do not see each other, in ${same ? 'one' : 'two'} rooms`);
          })
      )
    );
    const rooms = new Set(people.flatMap((person) => person.rooms));
    assert.equal(rooms.size, 1, `${when}: they were in ${rooms.size} workspaces`);
    return [...rooms][0];
  };

  for (const { actor, page } of people) {
    await page.goto('/', WAIT);
    await page.getByLabel('Email Address').fill(actor.email, WAIT);
    await page.getByLabel('Password', { exact: true }).fill(actor.password);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await button(page).waitFor(WAIT);
  }
  const opened = await meet('First visit');
  const created = await fixture.rows('workspaces', { project_id: project.id });
  assert.equal(created.length, 1, `${created.length} workspaces instead of 1 were created`);
  assert.equal(opened, created[0].id, 'They did not open the saved workspace');

  // A browser that saw the empty list, and whose request arrives only now, gets the same one.
  const late = await fixture.post(b.actor, `/api/v1/projects/${project.id}/workspaces`, {
    name: 'Main Workspace',
    onlyIfNone: true,
  });
  const answer = (await late.json()) as { workspace?: { id: string } };
  assert.deepEqual(
    [late.status, answer.workspace?.id],
    [200, opened],
    'A late first visit differs'
  );
  assert.deepEqual(
    await fixture.rows('workspaces', { project_id: project.id }),
    created,
    'A late first visit changed the saved workspaces'
  );

  // The dashboard now knows a workspace. It must be the same one.
  await Promise.all(people.map(({ page }) => page.reload()));
  assert.equal(await meet('Second visit'), opened, 'The second visit opened another workspace');
  fixture.report(
    'FIRST_WORKSPACE',
    'two first visits at the same moment created one workspace, and both people opened it, ' +
      'also after a reload. A late first visit got the same one'
  );
}
