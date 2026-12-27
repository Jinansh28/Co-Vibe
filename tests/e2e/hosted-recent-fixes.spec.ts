import { recentFixesScenario } from '../acceptance/scenarios/recentFixes.js';
import { hostedTest } from './hostedTest.js';

hostedTest('hosted Worker has the fixes of 2026-12-27', 240_000, async (fixture) => {
  fixture.report('RECENT_FIXES', (await recentFixesScenario(fixture)).join(' '));
});
