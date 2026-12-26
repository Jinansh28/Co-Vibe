import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createFixture } from '../fixture.ts';
import { openRoom } from '../roomClient.ts';
import { largeDocumentScenario, type LargeDocumentSizes } from '../scenarios/largeDocuments.ts';
import { startLocalWorker, type LocalOptions } from './localWorker.ts';

vi.setConfig({ testTimeout: 60_000 });

/** Cloudflare's documented limit for one value in a key-value-backed Durable Object. */
const KEY_VALUE_LIMIT = 131_072;

async function run(options: LocalOptions, sizes: LargeDocumentSizes) {
  const worker = await startLocalWorker(options);
  try {
    const fixture = await createFixture(worker.target);
    try {
      return await largeDocumentScenario(fixture, sizes, () => worker.restart());
    } finally {
      await fixture.cleanup();
    }
  } finally {
    await worker.stop();
  }
}

/** The room refuses a document above this size, on both storage types. */
const ROOM_MAXIMUM = 7_680_000;
const sizes: LargeDocumentSizes = {
  nearBytes: 1_900_000,
  stepBytes: 1_000_000,
  maximumBytes: 9_500_000,
};

/**
 * Simulated for both storage types. Neither run proves a hosted limit: the local engine does
 * not enforce the key-value limit, so the test applies it to every value that the room saves.
 */
describe('SIMULATED: large documents (BUG-029)', () => {
  it.each([
    ['production', { storage: 'key-value', valueLimit: KEY_VALUE_LIMIT }],
    ['staging', { storage: 'sqlite' }],
  ] as const)(
    '%s storage type: saves up to the maximum of the room, and keeps the last saved version',
    async (_label, options) => {
      const { savedBytes, refusedBytes } = await run(options, sizes);
      expect(savedBytes).toBeGreaterThan(ROOM_MAXIMUM - sizes.stepBytes - 1_000);
      expect(savedBytes).toBeLessThanOrEqual(ROOM_MAXIMUM);
      expect(refusedBytes).toBeGreaterThan(ROOM_MAXIMUM);
    }
  );

  it.each([
    ['production', { storage: 'key-value', valueLimit: KEY_VALUE_LIMIT }],
    ['staging', { storage: 'sqlite' }],
  ] as const)(
    '%s storage type: survives a restart at every size, growing and shrinking',
    async (_label, options) => {
      const worker = await startLocalWorker(options);
      try {
        const fixture = await createFixture(worker.target);
        try {
          const alice = await fixture.identity('Alice');
          const project = await fixture.project(alice, 'sizes');
          const workspaceId = await fixture.workspace(alice, project.id);
          let written = '';
          // Around the size of one part, around the limit of one value, and back again.
          for (const length of [1_000, 119_000, 121_000, 131_100, 600_000, 250_000, 2_000]) {
            const writer = await openRoom(fixture, alice, workspaceId);
            expect(writer.text() === written).toBe(true);
            writer.shortenTo(Math.min(length, written.length));
            const missing = length - writer.text().length;
            if (missing > 0) writer.insert(randomBytes(missing).toString('hex').slice(0, missing));
            await writer.settled();
            expect(writer.saves).toEqual([]);
            written = writer.text();
            expect(written).toHaveLength(length);
            writer.close();
            // Only the storage is left, so the next round reads what was saved.
            await worker.restart();
          }
          const reader = await openRoom(fixture, alice, workspaceId);
          expect(reader.text() === written).toBe(true);
          reader.close();
        } finally {
          await fixture.cleanup();
        }
      } finally {
        await worker.stop();
      }
    }
  );
});
