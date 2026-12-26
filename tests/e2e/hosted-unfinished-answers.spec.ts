import { TokenManager } from '../../apps/runtime/src/auth/tokenManager.js';
import { createPairingServer } from '../../apps/runtime/src/server/pairingServer.js';
import { createRuntimePairing } from '../../apps/runtime/src/server/runtimePairing.js';
import { unfinishedAnswersScenario } from '../acceptance/scenarios/unfinishedAnswers.js';
import { hostedTest } from './hostedTest.js';

/** Gemini cannot be told to refuse, so its answers are scripted. The runtime and Worker are real. */
hostedTest('hosted Worker saves an unfinished AI answer as failed', 180_000, (fixture) =>
  unfinishedAnswersScenario(fixture, { createPairingServer, createRuntimePairing, TokenManager })
);
