import fs from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { git, propose } from '../runtimes.ts';
import { reviewDecisionsScenario } from '../scenarios/reviewDecisions.ts';
import { withLocalRuntimes } from './withLocalRuntimes.ts';

vi.setConfig({ testTimeout: 90_000 });

/** Simulated: a real runtime process, Git and Worker in the local engine, a scripted model. */
it('SIMULATED: only one approval changes the file, however often people decide', () =>
  withLocalRuntimes(async ({ workspaceId, alice, bob, model }) => {
    const { runtime, computer, grant } = alice;
    const { root } = computer;
    fs.writeFileSync(path.join(root, 'review.txt'), 'before\n');
    git(root, 'add', 'review.txt');
    git(root, 'commit', '--quiet', '-m', 'File to review');
    const bobsGrant = await runtime.pair(bob.actor, workspaceId);
    await reviewDecisionsScenario({
      root,
      propose: async (text) =>
        (await propose(runtime, grant, workspaceId, `review.txt to "${text}"`)).changeSetId,
      first: (route, body) => runtime.call(grant, workspaceId, route, body),
      second: (route, body) => runtime.call(bobsGrant, workspaceId, route, body),
    });
    expect(model.requests.length).toBeGreaterThanOrEqual(6);
  }));
