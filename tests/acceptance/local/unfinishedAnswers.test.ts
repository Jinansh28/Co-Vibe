import { it, vi } from 'vitest';
import { TokenManager } from '../../../apps/runtime/src/auth/tokenManager.js';
import { createPairingServer } from '../../../apps/runtime/src/server/pairingServer.js';
import { createRuntimePairing } from '../../../apps/runtime/src/server/runtimePairing.js';
import { createFixture } from '../fixture.ts';
import { unfinishedAnswersScenario } from '../scenarios/unfinishedAnswers.ts';
import { startLocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 90_000 });

/** Simulated: the real runtime server and Worker, a fake database, and scripted Gemini answers. */
it('SIMULATED: an unfinished AI answer is never saved as a success (BUG-048)', async () => {
  const worker = await startLocalWorker();
  try {
    const fixture = await createFixture(worker.target);
    await unfinishedAnswersScenario(fixture, {
      createPairingServer,
      createRuntimePairing,
      TokenManager,
    });
    await fixture.cleanup();
  } finally {
    await worker.stop();
  }
});
