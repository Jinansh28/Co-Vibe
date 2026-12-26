import { afterAll, beforeAll, expect, it } from 'vitest';
import { readDocument, restoreDocument } from '../../../scripts/operate/backupDocuments.ts';
import { collectDocuments } from '../../../scripts/operate.ts';
import { createFixture, type Fixture, type Identity } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

let worker: LocalWorker;
let fixture: Fixture;
let owner: Identity;
let backup: Identity;

beforeAll(async () => {
  worker = await startLocalWorker();
  fixture = await createFixture(worker.target);
  owner = await fixture.identity('owner');
  backup = await fixture.identity('backup');
}, 60_000);
afterAll(async () => {
  await fixture?.cleanup();
  await worker?.stop();
});

const access = (person: Identity) => ({ api: worker.target.api, token: person.token });
async function workspace(label: string, role?: 'editor' | 'viewer') {
  const project = await fixture.project(owner, label);
  if (role) {
    await fixture.join(backup, project.joinCode);
    await fixture.setRole(backup, project.id, role);
  }
  return fixture.workspace(owner, project.id);
}

it('saves a large document as a viewer while two people edit, and restores it', async () => {
  const source = await workspace('source', 'viewer');
  const [one, two] = [
    await openRoom(fixture, owner, source),
    await openRoom(fixture, owner, source),
  ];
  one.insert('a'.repeat(1_500_000));
  one.shortenTo(1_400_000);
  two.insert('second author');
  await Promise.all([one.settled(), two.settled()]);
  await expect.poll(() => one.text() === two.text()).toBe(true);
  const typing = setInterval(() => two.insert('.'), 5);
  const during = await readDocument(access(backup), source);
  clearInterval(typing);
  expect(during!.files).toBe(1);

  await two.settled();
  await expect.poll(() => one.text() === two.text()).toBe(true);
  const saved = await readDocument(access(backup), source);
  const target = await workspace('target', 'editor');
  await restoreDocument(access(backup), target, saved!);
  // Only what the room saved survives this.
  await worker.restart();
  const reader = await openRoom(fixture, owner, target);
  expect(reader.text() === one.text() && reader.text().includes('second author')).toBe(true);
  for (const client of [one, two, reader]) client.close();
}, 90_000);

it('never writes into a room that is in use, and a viewer cannot restore', async () => {
  const source = await workspace('one', 'viewer');
  const used = await workspace('two', 'editor');
  for (const [id, text] of [
    [source, 'saved'],
    [used, 'newer'],
  ]) {
    const client = await openRoom(fixture, owner, id);
    client.insert(text);
    await client.settled();
    client.close();
  }
  const saved = await readDocument(access(backup), source);
  await expect(restoreDocument(access(backup), used, saved!)).rejects.toThrow('not empty');
  const still = await openRoom(fixture, owner, used);
  expect(still.text()).toBe('newer');
  still.close();

  const readOnly = await workspace('three', 'viewer');
  await expect(restoreDocument(access(backup), readOnly, saved!)).rejects.toThrow();
  expect(await readDocument(access(backup), readOnly)).toBeNull();
}, 90_000);

it('names every workspace that the backup account may not read', async () => {
  const empty = await workspace('empty', 'viewer');
  const foreign = await workspace('foreign');
  const result = await collectDocuments(access(backup), [foreign, empty]);
  expect(result).toEqual({ documents: {}, unread: [foreign] });
}, 90_000);
