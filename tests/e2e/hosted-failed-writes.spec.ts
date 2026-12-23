import { expect } from '@playwright/test';
import { refusedWritesScenario } from '../acceptance/scenarios/failedWrites.js';
import { hostedTest } from './hostedTest.js';

/** BUG-030. This states the requirement, so it fails until the fix is deployed. */
hostedTest('hosted Worker reports writes that the database refused', 180_000, async (fixture) => {
  expect(await refusedWritesScenario(fixture)).toEqual([]);
});
