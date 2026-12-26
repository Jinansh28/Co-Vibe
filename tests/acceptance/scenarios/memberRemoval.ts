import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { pause, until, type Fixture } from '../fixture.ts';
import { ACCESS_DENIED, connectionStatus, openRoom, type RoomClient } from '../roomClient.ts';

/** Types numbered markers until stopped. `sent` holds the time each one was typed. */
function typeContinuously(client: RoomClient, label: string, everyMs: number) {
  const sent: Array<{ marker: string; at: number }> = [];
  const timer = setInterval(() => {
    const marker = `<${label}${sent.length}-${randomBytes(4).toString('hex')}>`;
    // The time is taken first, so an edit is never counted as later than it was.
    sent.push({ marker, at: Date.now() });
    client.insert(marker);
  }, everyMs);
  return { sent, stop: () => clearInterval(timer) };
}

/**
 * BUG-026. Two people edit together and one is removed directly in the database, which sends
 * no notification. The rule under test: an edit that is typed after the removal was committed
 * is never accepted, saved or delivered, and the removed person receives nothing newer.
 */
export async function memberRemovalScenario(
  fixture: Fixture,
  /** Local runs restart the room here, to prove what was saved. */
  restartRoom?: () => Promise<void>
) {
  const alice = await fixture.identity('Alice');
  const bob = await fixture.identity('Bob');
  const project = await fixture.project(alice, 'removal');
  const workspaceId = await fixture.workspace(alice, project.id);
  await fixture.join(bob, project.joinCode);
  await fixture.setRole(bob, project.id, 'editor');

  let aliceRoom = await openRoom(fixture, alice, workspaceId);
  const bobRoom = await openRoom(fixture, bob, workspaceId);
  const aliceTyping = typeContinuously(aliceRoom, 'a', 60);
  const bobTyping = typeContinuously(bobRoom, 'b', 35);
  let removedAt = 0;
  try {
    await until(
      'both editors to see each other',
      () =>
        bobTyping.sent.slice(0, 5).filter(({ marker }) => aliceRoom.text().includes(marker))
          .length === 5 &&
        aliceTyping.sent.slice(0, 5).filter(({ marker }) => bobRoom.text().includes(marker))
          .length === 5
    );

    await fixture.removeMember(bob, project.id);
    // The database confirmed the change before this line, so later edits have no excuse.
    removedAt = Date.now();
    await until('the room to close the removed editor', () => bobRoom.closed);
    // Bob's editor keeps typing for a moment, as it would before the page reacts.
    await pause(400);
  } finally {
    bobTyping.stop();
    aliceTyping.stop();
  }

  assert.equal(bobRoom.closed!.code, ACCESS_DENIED, 'the removed member must be told not to retry');
  const lateBob = bobTyping.sent.filter(({ at }) => at > removedAt);
  const lateAlice = aliceTyping.sent.filter(({ at }) => at > removedAt);
  assert.ok(lateBob.length > 0, 'the test must type at least one edit after the removal');
  assert.ok(lateAlice.length > 0, 'the owner must type at least one edit after the removal');

  await until('the owner to keep an open connection', async () => {
    const reader = await openRoom(fixture, alice, workspaceId);
    const complete = reader.text() === aliceRoom.text();
    reader.close();
    return complete;
  });
  const assertNoLateEdits = (text: string, where: string) =>
    assert.deepEqual(
      lateBob.filter(({ marker }) => text.includes(marker)),
      [],
      `${where} contains edits typed after the removal`
    );
  assertNoLateEdits(aliceRoom.text(), "the owner's document");
  assert.deepEqual(
    lateAlice.filter(({ marker }) => bobRoom.received(marker)),
    [],
    'the removed member received document data typed after the removal'
  );
  assert.equal(aliceRoom.closed, undefined, 'the owner must stay connected');
  assert.ok(
    lateAlice.every(({ marker }) => aliceRoom.text().includes(marker)),
    'the owner must be able to keep editing'
  );

  assert.equal(
    await connectionStatus(fixture, bob, workspaceId),
    403,
    'a removed member must not reconnect'
  );
  assert.equal(
    (await fixture.request(bob, `/api/v1/projects/${project.id}`)).status,
    403,
    'a removed member must not read the project'
  );

  if (restartRoom) {
    const before = aliceRoom.text();
    aliceRoom.close();
    await restartRoom();
    aliceRoom = await openRoom(fixture, alice, workspaceId);
    assert.equal(aliceRoom.text(), before, 'the saved document must match what the owner saw');
    assertNoLateEdits(aliceRoom.text(), 'the saved document');
  }

  // Back as a viewer: reading works again and writing does not.
  await fixture.addMember(bob, project.id, 'viewer');
  const viewer = await openRoom(fixture, bob, workspaceId);
  assert.equal(viewer.text(), aliceRoom.text(), 'a viewer must read the current document');
  const ownerEdit = `<owner-${randomBytes(6).toString('hex')}>`;
  aliceRoom.insert(ownerEdit);
  await until('the viewer to receive an edit', () => viewer.text().includes(ownerEdit));
  const viewerEdit = `<viewer-${randomBytes(6).toString('hex')}>`;
  viewer.insert(viewerEdit);
  await until('the room to refuse the viewer', () => viewer.closed);
  assert.equal(viewer.closed!.code, ACCESS_DENIED);
  const reader = await openRoom(fixture, alice, workspaceId);
  assert.ok(!reader.text().includes(viewerEdit), 'the room accepted an edit from a viewer');
  assert.ok(!aliceRoom.received(viewerEdit), 'the room delivered an edit from a viewer');

  // An idle member is removed too. The next edit by someone else must not reach that socket.
  const idle = await openRoom(fixture, bob, workspaceId);
  await fixture.removeMember(bob, project.id);
  const secret = `<private-${randomBytes(6).toString('hex')}>`;
  aliceRoom.insert(secret);
  await until('the room to close the idle member', () => idle.closed);
  assert.equal(idle.closed!.code, ACCESS_DENIED);
  assert.ok(!idle.received(secret), 'an idle removed member received a new edit');
  reader.close();
  aliceRoom.close();

  const result = {
    acceptedBeforeRemoval: bobTyping.sent.length - lateBob.length,
    refusedAfterRemoval: lateBob.length,
    closeDelayMs: Math.max(0, bobRoom.closed!.at - removedAt),
  };
  fixture.report(
    'REMOVAL',
    `${result.refusedAfterRemoval} edits typed after the removal were refused, none was ` +
      `delivered or saved, and the connection closed ${result.closeDelayMs} ms after the commit`
  );
  return result;
}
