import { createFixture } from '../fixture.ts';
import { withTwoRuntimes, type TwoRuntimes } from '../scenarios/independentRuntimes.ts';
import { startNodeApi } from './nodeApi.ts';

/** Two real runtime processes, connected to the Worker's code in Node with a fake Supabase. */
export async function withLocalRuntimes(
  use: (setup: TwoRuntimes, api: Awaited<ReturnType<typeof startNodeApi>>) => Promise<void>
) {
  const api = await startNodeApi();
  try {
    const fixture = await createFixture(api.target);
    try {
      await withTwoRuntimes(fixture, (setup) => use(setup, api));
    } finally {
      await fixture.cleanup();
    }
  } finally {
    await api.stop();
  }
}
