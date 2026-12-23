import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { until, type Fixture } from '../fixture.ts';
import { openRoom, type RoomClient } from '../roomClient.ts';

export interface LargeDocumentSizes {
  /** A size that the storage must accept. */
  nearBytes: number;
  /** The document then grows by this much at a time. */
  stepBytes: number;
  /** The room must have refused a save before the document reaches this size. */
  maximumBytes: number;
}

/** Random text, so a lost, repeated or reordered part changes the hash. */
const block = (bytes: number) =>
  randomBytes(Math.ceil(bytes / 2))
    .toString('hex')
    .slice(0, bytes);

/**
 * BUG-029. The room saves the whole document as one storage value, and the storage refuses a
 * value above its limit. This does not show that large documents are safe. It measures the
 * limit of the storage in use and shows what is kept, what is lost and what people are told.
 */
export async function largeDocumentScenario(
  fixture: Fixture,
  { nearBytes, stepBytes, maximumBytes }: LargeDocumentSizes,
  /** Ends the room's memory. `stillLoaded` tells whether an answer came from memory. */
  unloadRoom: (stillLoaded: () => Promise<boolean>) => Promise<void>
) {
  const alice = await fixture.identity('Alice');
  const bob = await fixture.identity('Bob');
  const project = await fixture.project(alice, 'large');
  const workspaceId = await fixture.workspace(alice, project.id);
  await fixture.join(bob, project.joinCode);

  const read = async <T>(use: (reader: RoomClient) => T) => {
    const reader = await openRoom(fixture, bob, workspaceId);
    try {
      return use(reader);
    } finally {
      reader.close();
    }
  };
  const readHash = () => read((reader) => reader.hash());
  const grow = async (client: RoomClient, bytes: number) => {
    for (let left = bytes; left > 0; left -= 1_000_000) client.insert(block(Math.min(left, 1e6)));
    await client.settled();
  };

  // Near the limit: saved, complete after a restart, and no warning.
  let writer = await openRoom(fixture, alice, workspaceId);
  await grow(writer, nearBytes);
  assert.deepEqual(writer.saves, [], 'a document near the limit must save without a warning');
  const nearHash = writer.hash();
  assert.equal(await readHash(), nearHash, 'another member must receive the whole document');

  // Grow until a save is refused. The last accepted size is measured, not assumed.
  let savedHash = nearHash;
  let savedBytes = writer.storedBytes();
  let savedLength = writer.text().length;
  while (!writer.saves.length) {
    assert.ok(
      writer.storedBytes() < maximumBytes,
      `no save was refused up to ${writer.storedBytes()} bytes, so the limit was not tested`
    );
    await grow(writer, stepBytes);
    if (writer.saves.length) break;
    savedHash = writer.hash();
    savedBytes = writer.storedBytes();
    savedLength = writer.text().length;
  }
  const refusedBytes = writer.storedBytes();
  const refusedHash = writer.hash();
  assert.deepEqual(writer.saves, [false], 'the writer must be told that the document is not saved');
  const joined = await read((reader) => ({ hash: reader.hash(), saves: [...reader.saves] }));
  assert.equal(joined.hash, refusedHash, 'the room must still share the unsaved document');
  assert.deepEqual(joined.saves, [false], 'someone who joins now must get the same warning');

  // Unload with an unsaved document: exactly the last saved version comes back.
  writer.close();
  const stillLoaded = async () => (await readHash()) === refusedHash;
  await unloadRoom(stillLoaded);
  assert.equal(
    await readHash(),
    savedHash,
    'after a refused save, the room must restore exactly the last saved version'
  );

  // The browser still has the lost part, and gives it back when it reconnects.
  writer = await writer.reconnect();
  await writer.settled();
  assert.equal(await readHash(), refusedHash, 'a reconnected editor must restore its own edits');
  assert.equal(writer.saves.at(-1), false, 'the restored document is still too large to save');

  // Below the limit again: the warning is withdrawn and the document is durable.
  writer.shortenTo(savedLength);
  await writer.settled();
  assert.equal(writer.saves.at(-1), true, 'the room must say when saving works again');
  assert.equal(writer.hash(), savedHash);
  writer.insert('\n// saved after recovery\n');
  await writer.settled();
  const recoveredHash = writer.hash();
  // Too large once more, so an answer from memory differs from the saved version.
  await grow(writer, 2 * stepBytes);
  assert.equal(writer.saves.at(-1), false);
  const unsavedHash = writer.hash();
  writer.close();
  await unloadRoom(async () => (await readHash()) === unsavedHash);
  assert.equal(await readHash(), recoveredHash, 'the recovered document must survive a restart');

  fixture.report(
    'LARGE_DOCUMENT',
    `saved up to ${savedBytes} bytes, refused at ${refusedBytes} bytes with a warning, and ` +
      'restored the last saved version. Larger documents are still not durable'
  );
  return { savedBytes, refusedBytes };
}

/** Hosted rooms cannot be restarted, but one without connections leaves memory by itself. */
export async function waitForUnload(stillLoaded: () => Promise<boolean>): Promise<void> {
  const idleMs = 30_000;
  await until(
    'the room to leave memory',
    async () => {
      await new Promise((resolve) => setTimeout(resolve, idleMs));
      return !(await stillLoaded());
    },
    240_000
  );
}
