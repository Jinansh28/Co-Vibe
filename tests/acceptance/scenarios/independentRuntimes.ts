import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { until, type Fixture, type Identity } from '../fixture.ts';
import {
  createComputer,
  createOrigin,
  git,
  propose,
  removeTempDir,
  startScriptedModel,
  type Computer,
  type Runtime,
} from '../runtimes.ts';

export interface Person {
  name: string;
  actor: Identity;
  computer: Computer;
  runtime: Runtime;
  grant: string;
}
export interface TwoRuntimes {
  fixture: Fixture;
  projectId: string;
  workspaceId: string;
  alice: Person;
  bob: Person;
  model: Awaited<ReturnType<typeof startScriptedModel>>;
}

const fileOf = ({ computer }: Person, name: string) => path.join(computer.root, name);
const readFile = (person: Person, name: string) => fs.readFileSync(fileOf(person, name), 'utf8');

/** Two people in one workspace, each paired with a runtime in its own process and folder. */
export async function withTwoRuntimes(
  fixture: Fixture,
  use: (setup: TwoRuntimes) => Promise<void>
): Promise<void> {
  const origin = createOrigin();
  const model = await startScriptedModel();
  const people: Person[] = [];
  const computers: Computer[] = [];
  try {
    const actors = [await fixture.identity('Alice'), await fixture.identity('Bob')];
    const project = await fixture.project(actors[0], 'runtimes');
    const workspaceId = await fixture.workspace(actors[0], project.id);
    await fixture.join(actors[1], project.joinCode);
    for (const name of ['alice', 'bob'])
      computers.push(createComputer(fixture, name, workspaceId, origin, model.url));
    const started = await Promise.allSettled(computers.map((computer) => computer.start()));
    for (const [index, result] of started.entries()) {
      if (result.status === 'rejected') continue;
      const { value: runtime } = result;
      const name = ['alice', 'bob'][index];
      people.push({ name, actor: actors[index], computer: computers[index], runtime, grant: '' });
    }
    if (people.length !== 2) throw new Error('A runtime process did not start');
    for (const person of people)
      person.grant = await person.runtime.pair(person.actor, workspaceId);
    await use({
      fixture,
      projectId: project.id,
      workspaceId,
      alice: people[0],
      bob: people[1],
      model,
    });
  } finally {
    for (const person of people) await person.runtime.stop();
    for (const computer of computers) computer.remove();
    removeTempDir(origin);
    await model.stop();
  }
}

/** Grants, AI tools and approvals on each computer. Needs no message through the Worker. */
export async function runtimeOwnershipScenario({
  fixture,
  workspaceId,
  alice,
  bob,
  model,
}: TwoRuntimes): Promise<void> {
  const files = (runtime: Runtime, grant: string) =>
    runtime.call(grant, workspaceId, '/api/v1/files').then(({ status }) => status);
  assert.equal(await files(alice.runtime, alice.grant), 200);
  assert.equal(await files(bob.runtime, bob.grant), 200);
  assert.equal(await files(bob.runtime, alice.grant), 401, "Alice's grant worked on Bob's runtime");
  assert.equal(await files(alice.runtime, bob.grant), 401, "Bob's grant worked on Alice's runtime");

  // A code belongs to one runtime. Typing it into another computer must not pair that one.
  const challenge = await alice.runtime.challenge(alice.actor, workspaceId);
  const stolen = await bob.runtime.redeem(challenge);
  assert.notEqual(stolen.status, 200, "Bob's runtime redeemed a code made for Alice's runtime");
  assert.equal(stolen.token, undefined);

  // Each computer holds a different committed file, so a proposal shows where its tools ran.
  for (const person of [alice, bob]) {
    fs.writeFileSync(fileOf(person, 'machine.txt'), `${person.name}'s computer\n`);
    git(person.computer.root, 'add', 'machine.txt');
    git(person.computer.root, 'commit', '--quiet', '-m', `File of ${person.name}`);
  }
  const [aliceProposal, bobProposal] = await Promise.all(
    [alice, bob].map((person) => propose(person.runtime, person.grant, workspaceId, 'machine.txt'))
  );
  assert.ok(model.requests.length >= 6, 'both agents must have used the scripted model');
  for (const [person, proposal] of [
    [alice, aliceProposal],
    [bob, bobProposal],
  ] as const) {
    assert.equal(proposal.originalContent, `${person.name}'s computer\n`);
    assert.equal(proposal.modifiedContent, `${person.name}'s computer - edited\n`);
    assert.equal(
      readFile(person, 'machine.txt'),
      `${person.name}'s computer\n`,
      'a proposal changed a file before its approval'
    );
  }

  const route = `/api/v1/changesets/${aliceProposal.changeSetId}`;
  const call = (person: Person, grant: string, action = '') =>
    person.runtime
      .call(grant, workspaceId, route + action, action ? {} : undefined)
      .then(({ status }) => status);
  assert.equal(await call(bob, bob.grant), 404, "Bob's runtime knows Alice's proposal");
  assert.equal(await call(bob, bob.grant, '/accept'), 404);
  assert.equal(await call(alice, bob.grant, '/accept'), 401, "Bob approved on Alice's computer");
  assert.equal(await call(bob, alice.grant, '/accept'), 401, "Alice approved on Bob's computer");
  assert.equal(readFile(alice, 'machine.txt'), "alice's computer\n");
  assert.equal(await call(alice, alice.grant, '/accept'), 200);
  assert.equal(readFile(alice, 'machine.txt'), "alice's computer - edited\n");
  assert.equal(
    readFile(bob, 'machine.txt'),
    "bob's computer\n",
    "Alice's approval changed Bob's file"
  );

  // Alice's computer goes away. Bob's pairing, proposal and files are not affected.
  await alice.runtime.stop();
  assert.equal(await files(bob.runtime, bob.grant), 200);
  const own = await bob.runtime.call(
    bob.grant,
    workspaceId,
    `/api/v1/changesets/${bobProposal.changeSetId}`
  );
  assert.equal(own.status, 200);
  alice.runtime = await alice.computer.start();
  assert.equal(
    await files(alice.runtime, alice.grant),
    401,
    'a restarted runtime must ask for a new pairing'
  );
  alice.grant = await alice.runtime.pair(alice.actor, workspaceId);
  assert.equal(await files(alice.runtime, alice.grant), 200);
  assert.equal(await files(bob.runtime, bob.grant), 200, "a new pairing ended Bob's pairing");
  fixture.report(
    'RUNTIME_OWNERSHIP',
    'two runtime processes kept grants, codes, AI tools, proposals and approvals apart. ' +
      'The AI model was scripted'
  );
}

/** Git and approvals that the Worker sends to a runtime. On staging this needs the TASK-061 fix deployed. */
export async function runtimeRoutingScenario({
  fixture,
  workspaceId,
  alice,
  bob,
}: TwoRuntimes): Promise<void> {
  const workspace = `/api/v1/workspaces/${workspaceId}`;
  const status = (person: Person) => fixture.request(person.actor, `${workspace}/status`);
  /** The untracked files that Git reports. Each computer has its own, so they tell whose it is. */
  const seen = async (person: Person) => {
    const response = await status(person);
    if (response.status !== 200) return `HTTP ${response.status}`;
    return ((await response.json()) as { status: { untracked: string[] } }).status.untracked.join();
  };
  const head = ({ computer }: Person) => git(computer.root, 'rev-parse', 'HEAD');
  const localBranch = ({ computer }: Person) => git(computer.root, 'branch', '--show-current');
  const reachable = async (person: Person) => {
    let last = '';
    await until(`the Worker to reach the runtime of ${person.name}`, async () => {
      last = await seen(person);
      return !last.startsWith('HTTP');
    }).catch(() =>
      assert.fail(`the Worker could not reach the runtime of ${person.name}: ${last}`)
    );
  };

  for (const person of [alice, bob])
    fs.writeFileSync(fileOf(person, `${person.name}-only.txt`), 'not committed\n');
  await reachable(alice);
  await reachable(bob);
  assert.deepEqual(
    await Promise.all([seen(alice), seen(bob)]),
    ['alice-only.txt', 'bob-only.txt'],
    'Git status came from the wrong computer'
  );

  const bobHead = head(bob);
  const switched = await fixture.post(alice.actor, `${workspace}/branch`, {
    branchName: 'alice-feature',
  });
  assert.equal(switched.status, 200);
  assert.deepEqual([localBranch(alice), localBranch(bob)], ['alice-feature', 'bob-main']);

  const aliceHead = head(alice);
  const committed = await fixture.post(bob.actor, `${workspace}/commit`, {
    message: 'Release commit',
    stageAll: true,
  });
  assert.equal(committed.status, 200);
  assert.notEqual(head(bob), bobHead, 'the commit did not reach the computer of its author');
  assert.equal(head(alice), aliceHead, "Bob's commit changed Alice's repository");
  assert.match(git(bob.computer.root, 'show', '--name-only', '--format='), /^bob-only\.txt$/);
  fs.writeFileSync(fileOf(bob, 'bob-later.txt'), 'not committed\n');

  // Alice shares a proposal. Her approval applies to her computer only.
  const proposal = await propose(alice.runtime, alice.grant, workspaceId, 'shared.txt');
  const task = (await (
    await fixture.post(alice.actor, `${workspace}/agent/tasks`, { prompt: 'Release task' })
  ).json()) as { taskId: string; runId: string };
  const [saved] = await saveProposal(fixture, alice.actor, task, proposal);
  const accept = (person: Person) =>
    fixture.post(person.actor, `/api/v1/changesets/${saved.id}/accept`, {}).then((r) => r.status);
  assert.equal(await accept(alice), 200);
  assert.equal(readFile(alice, 'shared.txt'), 'shared text - edited\n');
  assert.equal(
    readFile(bob, 'shared.txt'),
    'shared text\n',
    "a change reached Bob's computer without Bob's approval"
  );
  assert.equal(await accept(bob), 200, 'Bob must be able to approve the change for himself');
  assert.equal(readFile(bob, 'shared.txt'), 'shared text - edited\n');

  // Without her own runtime, Alice gets an error. Her commands never go to Bob's computer.
  await alice.runtime.stop();
  await until("the Worker to notice that Alice's runtime is gone", async () =>
    (await seen(alice)).startsWith('HTTP')
  );
  assert.equal(await seen(alice), 'HTTP 503');
  const misdirected = await fixture.post(alice.actor, `${workspace}/branch`, {
    branchName: 'must-not-exist',
  });
  assert.equal(misdirected.status, 503);
  assert.equal(git(bob.computer.root, 'branch', '--list', 'must-not-exist'), '');
  assert.equal(await seen(bob), 'bob-later.txt', "Alice's disconnection affected Bob's runtime");

  alice.runtime = await alice.computer.start();
  alice.grant = await alice.runtime.pair(alice.actor, workspaceId);
  await reachable(alice);
  assert.deepEqual(
    await Promise.all([seen(alice), seen(bob)]),
    ['alice-only.txt', 'bob-later.txt'],
    "Alice's new pairing replaced Bob's runtime"
  );
  fixture.report(
    'RUNTIME_ROUTING',
    'Git and approvals reached only the runtime of the person who sent them'
  );
}

/** Saves a proposal for review as the website does. Returns its row. */
async function saveProposal(
  fixture: Fixture,
  actor: Identity,
  { taskId, runId }: { taskId: string; runId: string },
  proposal: Awaited<ReturnType<typeof propose>>
) {
  const response = await fixture.post(
    actor,
    `/api/v1/agent/tasks/${taskId}/runs/${runId}/changeset`,
    {
      changeSetId: proposal.changeSetId,
      patch: proposal.patch,
      changedFiles: proposal.changedFiles,
    }
  );
  assert.equal(response.status, 201);
  return fixture.rows('change_sets', { id: proposal.changeSetId });
}
