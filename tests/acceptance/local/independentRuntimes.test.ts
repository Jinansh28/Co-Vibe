import { describe, it, vi } from 'vitest';
import {
  runtimeOwnershipScenario,
  runtimeRoutingScenario,
} from '../scenarios/independentRuntimes.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ testTimeout: 90_000 });

/** Simulated: real runtime processes and Git, the Worker's code in Node, a scripted model. */
describe('SIMULATED: two independent runtimes', () => {
  it('keeps grants, codes, AI tools and approvals on the computer of their owner', () =>
    withLocalRuntimes(runtimeOwnershipScenario));

  it('sends Git and approvals only to the runtime of the person who asked', () =>
    withLocalRuntimes(runtimeRoutingScenario));
});
