import { withTwoRuntimes } from '../acceptance/scenarios/independentRuntimes.js';
import {
  removeSandboxes,
  reusedAddressScenario,
  runtimeFixesScenario,
} from '../acceptance/scenarios/runtimeFixes.js';
import { hostedTest } from './hostedTest.js';

/** The shipped runtime, real Docker and Git on this computer, and the staging Worker. */
hostedTest('hosted runtime has the fixes of 2026-12-27', 420_000, (fixture) =>
  withTwoRuntimes(fixture, async (two) => {
    try {
      fixture.report('RUNTIME_FIXES', (await runtimeFixesScenario(two)).join(' '));
    } finally {
      removeSandboxes(two.workspaceId);
    }
  })
);

hostedTest('hosted accounts stay apart when an address is used again', 120_000, async (fixture) => {
  await reusedAddressScenario(fixture);
  fixture.report('REUSED_ADDRESS', 'BUG-088');
});
