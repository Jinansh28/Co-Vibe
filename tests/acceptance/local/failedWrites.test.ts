import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixture, type Fixture } from '../fixture.ts';
import {
  createWriteContext,
  observeFailedWrite,
  refusedWritesScenario,
  writeOperations,
  type WriteContext,
  type WriteOutcome,
} from '../scenarios/failedWrites.ts';
import { startLocalWorker, type LocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 45_000, hookTimeout: 45_000 });

/** Simulated: the real Worker in the local engine, with a fake Supabase that refuses writes. */
describe('SIMULATED: failed database writes (BUG-030)', () => {
  let worker: LocalWorker;
  let fixture: Fixture;
  let context: WriteContext;
  beforeAll(async () => {
    worker = await startLocalWorker();
    fixture = await createFixture(worker.target);
    context = await createWriteContext(fixture);
  });
  afterAll(async () => {
    await fixture?.cleanup();
    await worker?.stop();
  });

  describe.each(['http-500', 'network'] as const)('%s', (kind) => {
    describe.each(writeOperations)('$name', ({ table, method, open = [], prepare }) => {
      let outcome: WriteOutcome;
      let attempts: number;
      beforeAll(async () => {
        const write = await prepare(fixture, context);
        outcome = await observeFailedWrite(write, async () => {
          worker.supabase.fail(table, [method], kind);
          try {
            return await write.send();
          } finally {
            worker.supabase.recover();
          }
        });
        attempts = worker.supabase.hits;
      });

      /** `it.fails` marks a known defect. It turns red as soon as the defect is fixed. */
      const required = (defect: (typeof open)[number], rule: string) =>
        open.includes(defect)
          ? { run: it.fails, title: `BUG-030 open, required but not true yet: ${rule}` }
          : { run: it, title: rule };

      it('tries the refused write once, hides database details, and saves it on a retry', () => {
        expect(attempts).toBe(1);
        expect(outcome.leaked).toBe(false);
        expect(outcome.retryStatus).toBeLessThan(300);
        expect(outcome.savedByRetry).toBe(1);
      });

      const reported = required('reports success', 'the answer says that the write failed');
      reported.run(reported.title, () => expect(outcome.status).toBeGreaterThanOrEqual(500));

      const clean = required('leaves a partial record', 'the failed request leaves nothing behind');
      clean.run(clean.title, () => expect(outcome.leftBehind).toBe(0));
    });
  });

  it('rehearses the staging scenario and finds only the known defects', async () => {
    const staging = await createFixture(worker.target);
    try {
      expect(await refusedWritesScenario(staging)).toEqual(
        writeOperations
          .filter(({ refusable, open }) => refusable && open?.includes('reports success'))
          .map(({ name }) => `${name}: reports success`)
      );
    } finally {
      await staging.cleanup();
    }
  });

  describe('saving a task status from the website', () => {
    // The website sends PATCH from another origin, so the browser asks for permission first.
    let allowed: string | null;
    beforeAll(async () => {
      const answer = await fetch(`${worker.target.api}/api/v1/agent/tasks/any/status`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://app.test', 'Access-Control-Request-Method': 'PATCH' },
      });
      expect(answer.headers.get('Access-Control-Allow-Origin')).toBe('https://app.test');
      allowed = answer.headers.get('Access-Control-Allow-Methods');
      expect(allowed).toContain('POST');
    });

    it.fails('BUG-037 open, required but not true yet: the browser may send it', () =>
      expect(allowed).toContain('PATCH')
    );
  });
});
