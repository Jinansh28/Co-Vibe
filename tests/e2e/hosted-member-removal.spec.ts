import { memberRemovalScenario } from '../acceptance/scenarios/memberRemoval.js';
import { hostedTest } from './hostedTest.js';

/**
 * BUG-026. An outage is not tested here, because staging has no way to stop its own database.
 * `tests/acceptance/local/memberRemoval.test.ts` simulates one.
 */
hostedTest('hosted room refuses a member who is removed while editing', 180_000, (fixture) =>
  memberRemovalScenario(fixture)
);
