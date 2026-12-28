import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createFixture, until, type Fixture } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let worker: LocalWorker;
let fixture: Fixture;
beforeAll(async () => {
  worker = await startLocalWorker();
  fixture = await createFixture(worker.target);
});
afterAll(async () => {
  await fixture?.cleanup();
  await worker?.stop();
});

it('SIMULATED: a new file has its text once when two people open it together (BUG-066)', async () => {
  const alice = await fixture.identity('Alice');
  const bob = await fixture.identity('Bob');
  const project = await fixture.project(alice, 'fill');
  const workspaceId = await fixture.workspace(alice, project.id);
  await fixture.join(bob, project.joinCode);
  const people = await Promise.all([alice, bob].map((who) => openRoom(fixture, who, workspaceId)));
  const text = 'const greeting = "नमस्ते 🎉";\n';
  await Promise.all(people.map((person) => person.fill(text)));
  for (const person of people) expect(person.text()).toBe(text);

  // An edit after the fill reaches the other person, and a late request changes nothing.
  people[0].insert('// Alice');
  await until('the edit to arrive', () => people[1].text() === `${text}// Alice`);
  await people[1].fill(text);
  for (const person of people) person.close();
  const later = await openRoom(fixture, bob, workspaceId);
  expect(later.text()).toBe(`${text}// Alice`);
  later.close();
});
