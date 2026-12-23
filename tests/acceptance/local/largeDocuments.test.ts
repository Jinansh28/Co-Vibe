import { describe, expect, it, vi } from 'vitest';
import { createFixture } from '../fixture.ts';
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

/**
 * Simulated for both storage types. Neither run proves a hosted limit: the local engine does
 * not enforce the key-value limit, so the test applies it, and its SQLite limit is its own.
 */
describe.concurrent('SIMULATED: large documents (BUG-029)', () => {
  it('production storage type: keeps the last version that fits in 131,072 bytes', async () => {
    const { savedBytes, refusedBytes } = await run(
      { storage: 'key-value', valueLimit: KEY_VALUE_LIMIT },
      { nearBytes: 124_000, stepBytes: 2_500, maximumBytes: 145_000 }
    );
    expect(savedBytes).toBeLessThanOrEqual(KEY_VALUE_LIMIT);
    expect(savedBytes).toBeGreaterThan(KEY_VALUE_LIMIT - 3_000);
    expect(refusedBytes).toBeGreaterThan(KEY_VALUE_LIMIT);
  });

  it('staging storage type: saves documents that production storage would refuse', async () => {
    // No limit is applied here. The refusal comes from the local engine's real SQLite storage.
    const { savedBytes } = await run(
      { storage: 'sqlite' },
      { nearBytes: 1_900_000, stepBytes: 1_000_000, maximumBytes: 9_500_000 }
    );
    expect(savedBytes).toBeGreaterThan(10 * KEY_VALUE_LIMIT);
  });
});
