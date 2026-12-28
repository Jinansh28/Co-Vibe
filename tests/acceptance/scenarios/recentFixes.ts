import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { until, type Fixture, type Identity } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';

const ATTEMPTS_PER_DAY = 20;
const LISTED_TASKS = 50;

/**
 * Checks fixes of 2026-12-27 where they run: the Worker, its rooms and its database. Returns the
 * bugs whose own scenario passed, for the report.
 */
export async function recentFixesScenario(fixture: Fixture): Promise<string[]> {
  const alice = await fixture.identity('Alice');
  const bob = await fixture.identity('Bob');
  const passed: string[] = [];
  const status = async (answer: Promise<Response>) => (await answer).status;
  const join = (who: Identity, joinCode: string) =>
    status(fixture.post(who, '/api/v1/projects/join', { joinCode }));

  const project = await fixture.project(alice, 'fixes');
  const workspaceId = await fixture.workspace(alice, project.id);
  assert.match(project.joinCode, /^[A-Z0-9]{10}$/, 'a new collaboration code has 10 characters');
  passed.push('BUG-089');

  // A person clicks twice, or uses two tabs.
  const both = await Promise.all([join(bob, project.joinCode), join(bob, project.joinCode)]);
  assert.deepEqual(both.sort(), [201, 409], 'joining twice at once');
  passed.push('BUG-078');

  const me = '/api/v1/auth/me';
  assert.equal(await status(fixture.request(alice, me)), 200);
  const withoutHeader = await fetch(new URL(`${me}?token=${alice.token}`, fixture.api));
  assert.equal(withoutHeader.status, 401, 'a normal request with its token in the address');
  passed.push('BUG-081');

  const a = await openRoom(fixture, alice, workspaceId);
  const b = await openRoom(fixture, bob, workspaceId);
  try {
    const text = 'const greeting = "नमस्ते 🎉";\n';
    await Promise.all([a.fill(text), b.fill(text)]);
    assert.deepEqual([a.text(), b.text()], [text, text], 'a new file that two people open at once');
    passed.push('BUG-066');

    b.insert('// Bob');
    await until('the edit to arrive', () => a.text() === `${text}// Bob`);
    // Resolves only after the room confirmed a save that contains the edit.
    await b.settled();
    assert.ok(!b.saves.includes(false), 'the room saved the document');
  } finally {
    a.close();
    b.close();
  }

  const codePath = `/api/v1/projects/${project.id}/join-code`;
  assert.equal(await status(fixture.post(bob, codePath, {})), 403, 'an editor replaces the code');
  const replaced = await fixture.post(alice, codePath, {});
  assert.equal(replaced.status, 200, 'the owner replaces the code');
  const { joinCode } = (await replaced.json()) as { joinCode: string };
  const carol = await fixture.identity('Carol');
  assert.equal(await join(carol, project.joinCode), 404, 'the replaced code');
  for (let attempt = 2; attempt <= ATTEMPTS_PER_DAY; attempt++)
    assert.equal(await join(carol, 'NOSUCHCODE'), 404, `attempt ${attempt}`);
  assert.equal(await join(carol, joinCode), 429, 'the right code after too many attempts');
  passed.push('TASK-join-limit');

  const tasksPath = `/api/v1/workspaces/${workspaceId}/agent/tasks`;
  for (let i = 0; i <= LISTED_TASKS; i++) {
    const ids = { taskId: randomUUID(), runId: randomUUID() };
    const saved = await fixture.post(alice, tasksPath, { prompt: `Task ${i}`, ...ids });
    assert.equal(saved.status, 201, 'saving a task');
  }
  const list = await fixture.request(alice, tasksPath);
  const { tasks } = (await list.json()) as { tasks: Array<Record<string, unknown>> };
  assert.equal(tasks.length, LISTED_TASKS, 'the list of tasks has a limit');
  assert.ok(!JSON.stringify(tasks).includes('"patch"'), 'the list contains no patches');
  passed.push('BUG-071');

  return passed;
}
