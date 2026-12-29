import { createFixture } from '../fixture.ts';
import { withTwoRuntimes, type TwoRuntimes } from '../scenarios/independentRuntimes.ts';
import { startLocalWorker, type LocalOptions, type LocalWorker } from './localWorker.ts';

/** Two real runtime processes, connected to the real Worker in the local Workers engine. */
export async function withLocalRuntimes(
  use: (setup: TwoRuntimes, worker: LocalWorker) => Promise<void>,
  options?: LocalOptions
) {
  const worker = await startLocalWorker(options);
  try {
    const fixture = await createFixture(worker.target);
    try {
      await withTwoRuntimes(fixture, (setup) => use(setup, worker));
    } finally {
      await fixture.cleanup();
    }
  } finally {
    await worker.stop();
  }
}
