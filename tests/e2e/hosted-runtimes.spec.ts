import {
  runtimeOwnershipScenario,
  runtimeRoutingScenario,
  withTwoRuntimes,
} from '../acceptance/scenarios/independentRuntimes.js';
import { hostedTest } from './hostedTest.js';

/**
 * Two runtime processes on this computer stand in for two computers. Their grants come from
 * the staging Worker. The AI model is scripted. `hosted-release.spec.ts` uses a real one.
 */
hostedTest(
  'hosted grants keep two runtimes, their AI tools and approvals apart',
  240_000,
  (fixture) => withTwoRuntimes(fixture, runtimeOwnershipScenario)
);

/** This states the requirement, so it fails until TASK-061 is fixed and deployed. */
hostedTest('hosted Worker sends Git and approvals to the right runtime', 240_000, (fixture) =>
  withTwoRuntimes(fixture, runtimeRoutingScenario)
);
