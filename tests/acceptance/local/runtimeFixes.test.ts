import { spawnSync } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { createFixture } from '../fixture.ts';
import {
  failedRepairScenario,
  removeSandboxes,
  reusedAddressScenario,
  runtimeFixesScenario,
} from '../scenarios/runtimeFixes.ts';
import { startLocalWorker } from './localWorker.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ testTimeout: 240_000 });

/** Real runtime, Docker and Git. The Worker runs in the local engine with a fake Supabase. */
it.each([
  ['has the fixes of 2026-12-27 in the shipped runtime', runtimeFixesScenario, 7, 0],
  ['has them with a Worker as far away as the hosted one', runtimeFixesScenario, 7, 150],
  ['explains a repair that failed, and shows it the current files', failedRepairScenario, 3, 0],
] as const)('%s', async (_name, scenario, count, delayMs) => {
  const image = spawnSync('docker', ['image', 'inspect', 'node:22-bookworm-slim']);
  if (image.status !== 0) {
    if (process.env.COVIBE_REQUIRE_DOCKER) throw new Error('Docker or the image is missing');
    return console.warn('SKIPPED: Docker or the image is missing');
  }
  await withLocalRuntimes(
    async (two) => {
      try {
        expect(await scenario(two)).toHaveLength(count);
      } finally {
        removeSandboxes(two.workspaceId);
      }
    },
    { delayMs }
  );
});

it('SIMULATED: a new person never gets the account of an address that somebody else had', async () => {
  const worker = await startLocalWorker();
  try {
    const fixture = await createFixture(worker.target);
    await reusedAddressScenario(fixture);
    await fixture.cleanup();
  } finally {
    await worker.stop();
  }
});
