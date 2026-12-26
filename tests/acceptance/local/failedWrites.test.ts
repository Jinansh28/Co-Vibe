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
    describe.each(writeOperations)('$name', ({ table, method, prepare }) => {
      let outcome: WriteOutcome;
      let attempts: number;
      beforeAll(async () => {
        worker.target.ownership?.release();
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

      it('tries the refused write once, hides database details, and saves it on a retry', () => {
        expect(attempts).toBe(1);
        expect(outcome.leaked).toBe(false);
        expect(outcome.retryStatus).toBeLessThan(300);
        expect(outcome.savedByRetry).toBe(1);
      });

      it('says that the write failed', () => expect(outcome.status).toBeGreaterThanOrEqual(500));

      it('leaves nothing behind', () => expect(outcome.leftBehind).toBe(0));
    });
  });

  it('rehearses the staging scenario and finds no defects', async () => {
    const staging = await createFixture(worker.target);
    try {
      expect(await refusedWritesScenario(staging)).toEqual([]);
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

    // `taskStatus.test.ts` sends it and checks what is saved.
    it('is something that the browser may send (BUG-037)', () =>
      expect(allowed).toContain('PATCH'));
  });
});
