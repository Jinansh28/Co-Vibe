import { describe, expect, it, vi } from 'vitest';
import { createComputer } from '../runtimes.ts';
import {
  runtimeOwnershipScenario,
  runtimeRoutingScenario,
} from '../scenarios/independentRuntimes.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ testTimeout: 90_000 });

/** Simulated: real runtime processes, Git and Worker in the local engine, a scripted model. */
describe('SIMULATED: two independent runtimes', () => {
  it('keeps grants, codes, AI tools and approvals on the computer of their owner', () =>
    withLocalRuntimes(runtimeOwnershipScenario));

  it('sends Git and approvals only to the runtime of the person who asked', () =>
    withLocalRuntimes(runtimeRoutingScenario));

  it('reports why a pairing failed, without the code', () =>
    withLocalRuntimes(async ({ fixture, workspaceId, alice, model }) => {
      const reports: string[][] = [];
      const offline = {
        ...fixture,
        api: 'http://127.0.0.1:9',
        report: (...line: [string, string]) => void reports.push(line),
      };
      const { root } = alice.computer;
      const computer = createComputer(offline, 'offline', workspaceId, root, model.url);
      try {
        const runtime = await computer.start();
        try {
          await expect(runtime.pair(alice.actor, workspaceId)).rejects.toThrow(
            'Pairing returned HTTP 401, worker_unreachable'
          );
        } finally {
          await runtime.stop();
        }
      } finally {
        computer.remove();
      }
      expect(reports).toEqual([['PAIRING_FAILED', 'HTTP 401, worker_unreachable']]);
    }));
});
