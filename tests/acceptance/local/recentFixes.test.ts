import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createFixture, type Fixture } from '../fixture.ts';
import { recentFixesScenario } from '../scenarios/recentFixes.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let worker: LocalWorker;
let fixture: Fixture;
beforeAll(async () => {
  worker = await startLocalWorker();
  fixture = await createFixture(worker.target);
});
afterAll(async () => {
  await fixture?.cleanup();
  await worker?.stop();
});

it('SIMULATED: the hosted check of the fixes of 2026-12-27', async () => {
  expect(await recentFixesScenario(fixture)).toHaveLength(6);
});
