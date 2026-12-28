import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { rootDir } from '../../../scripts/lib/guard.ts';
import { createFixture } from '../fixture.ts';
import { overall, PLANS, type LoadRun } from '../load/plans.ts';
import { judge, quantile, quantiles, runLoad, slowParts, type LoadPlan } from '../load/roomLoad.ts';
import { loadScenario } from '../load/scenario.ts';
import { startLocalWorker } from './localWorker.ts';

vi.setConfig({ testTimeout: 60_000 });

const plan: LoadPlan = {
  people: 5,
  editsPerSecond: 5,
  quietMs: 1_000,
  warmupMs: 500,
  measuredMs: 3_000,
  settleMs: 3_000,
  windowMs: 1_000,
};

const wranglerRequire = createRequire(
  createRequire(path.join(rootDir, 'apps/api/package.json')).resolve('wrangler/package.json')
);
const { WebSocketServer } = createRequire(wranglerRequire.resolve('miniflare'))('ws');

/** Timers on Windows can be 16 ms late, which is too much for a delay that has to be known. */
function after(ms: number, act: () => void): void {
  const due = performance.now() + ms;
  const check = () => void (performance.now() >= due ? act() : setImmediate(check));
  setTimeout(check, ms - 20);
}

/**
 * Passes edits on after a known time, and cursor positions at once, like the room. `networkMs`
 * delays both. It can lose an edit or cut a connection.
 */
async function relay({
  delayMs = 0,
  networkMs = 0,
  loseEdit = -1,
  cutAtFrame = -1,
  quietMs = plan.quietMs,
} = {}) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  let frames = 0;
  let edits = 0;
  server.on('connection', (socket: any) => {
    socket.on('message', (frame: Buffer) => {
      const number = frames++;
      if (number === cutAtFrame) return void socket.close(1013);
      // Cursor positions are left out here, because losing one of them is not a lost edit.
      if (frame[0] === 0 && edits++ === loseEdit) return;
      after(networkMs + (frame[0] === 1 ? 0 : delayMs), () => {
        for (const other of server.clients) if (other !== socket) other.send(frame);
      });
    });
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    return await runLoad({ ...plan, quietMs }, () => url);
  } finally {
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}

const measured = {
  missing: 0,
  closed: [] as number[],
  firstDelivery: quantiles([400, 420]),
  waitAtMostMs: 220,
  scheduleDelay: quantiles([1]),
};

describe('load test: its own measurement', () => {
  it('takes p95 from all values, without averaging', () => {
    const hundred = Array.from({ length: 100 }, (_, index) => index + 1);
    expect([0.5, 0.95, 0.99, 1].map((share) => quantile(hundred, share))).toEqual([
      50, 95, 99, 100,
    ]);
    expect(quantile([7], 0.95)).toBe(7);
    expect(quantiles([299, 300, 301]).late).toBe(2);
  });

  it('passes only a complete and punctual run below the limit', () => {
    const verdict = (change: object) => judge({ ...measured, ...change }).verdict;
    expect(verdict({})).toBe('pass');
    expect(verdict({ waitAtMostMs: 298.9 })).toBe('pass');
    expect(verdict({ waitAtMostMs: 299 })).toBe('not_conclusive');
    expect(verdict({ firstDelivery: quantiles([]) })).toBe('invalid');
    expect(verdict({ scheduleDelay: quantiles([21]) })).toBe('invalid');
    expect(verdict({ missing: 1 })).toBe('failed');
    expect(verdict({ closed: [1013] })).toBe('failed');
  });

  it('lets the worst run decide, and needs every run', () => {
    const run = (verdict: string) => ({ verdict }) as LoadRun;
    expect(overall([run('pass'), run('pass'), run('pass')], 3)).toBe('pass');
    expect(overall([run('pass'), run('not_conclusive'), run('pass')], 3)).toBe('not_conclusive');
    expect(overall([run('pass'), run('failed')], 3)).toBe('failed');
    expect(overall([run('pass'), run('pass')], 3)).toBe('invalid');
    expect(overall([], 3)).toBe('invalid');
  });

  it('decides BUG-026 only with 5 and with 20 people, three times for five minutes', () => {
    const deciding = Object.values(PLANS).filter(({ decides }) => decides);
    expect(deciding.map(({ plan: { people } }) => people)).toEqual([5, 20]);
    for (const { runs, plan: full } of deciding)
      expect([runs, full.measuredMs, full.editsPerSecond]).toEqual([3, 300_000, 5]);
  });

  it('measures a known delay', async () => {
    const result = await relay({ delayMs: 100 });
    expect(result).toMatchObject({ missing: 0, closed: [], people: 5 });
    expect(result.firstDelivery.count).toBeGreaterThan(60);
    expect(result.everyDelivery.count).toBe(result.firstDelivery.count * 4);
    expect(result.firstDelivery.p50).toBeGreaterThanOrEqual(99);
    expect(result.firstDelivery.p50).toBeLessThan(160);
  });

  it('does not pass a room that answers after the limit', async () => {
    const result = await relay({ delayMs: 320 });
    expect(result.firstDelivery.p50).toBeGreaterThanOrEqual(319);
    expect(result.waitAtMostMs).toBeGreaterThanOrEqual(299);
    expect(result.verdict).not.toBe('pass');
  });

  it('does not count the network as waiting, and never makes the wait look shorter', async () => {
    // Three positions, so that one slow trip does not decide what the network needs.
    const result = await relay({ delayMs: 60, networkMs: 150, quietMs: 3_000 });
    expect(result.networkMs).toBeGreaterThanOrEqual(149);
    expect(result.networkMs).toBeLessThan(200);
    expect(result.waitAtMostMs).toBeGreaterThanOrEqual(result.firstDelivery.p95 - 200);
    expect(result.waitAtMostMs).toBeGreaterThanOrEqual(59);
  });

  it('shows whether cursors and the network were slow together with the edits', async () => {
    const at = (second: number, took: number) => ({ sentAt: 1_000 + second * 1000, took });
    const edits = [at(1, 100), at(6, 900), at(11, 100)];
    expect(slowParts(edits, [at(1, 50), at(6, 60)], [at(6, 20)], 1_000)).toEqual([
      { second: 5, edits: 900, cursors: 60, route: 20 },
    ]);
    // The relay delays only edits, as a slow permission check does.
    const result = await relay({ delayMs: 320 });
    expect(result.cursors.count).toBeGreaterThan(20);
    expect(result.cursors.p50).toBeLessThan(100);
    expect(result.slowParts.length).toBeGreaterThan(0);
    expect(result.slowParts[0].cursors).toBeLessThan(result.slowParts[0].edits - 100);
  });

  it('fails if one edit is lost or one connection ends', async () => {
    const lost = await relay({ loseEdit: 30 });
    expect(lost.verdict).toBe('failed');
    expect(lost.missing).toBe(1);
    const cut = await relay({ cutAtFrame: 30 });
    expect(cut.verdict).toBe('failed');
    expect(cut.closed).toEqual([1013]);
  });
});

/** The database is simulated, so the figures say nothing about staging. */
describe('SIMULATED: load test against the real room code', () => {
  it('contains the permission check in every delivery, and finds every edit saved', async () => {
    const worker = await startLocalWorker();
    const once = async (checkMs: number) => {
      const fixture = await createFixture(worker.target);
      try {
        worker.supabase.delayMembership(checkMs);
        return await loadScenario(fixture, plan, 1);
      } finally {
        worker.supabase.delayMembership(0);
        await fixture.cleanup();
      }
    };
    try {
      const { runs } = await once(60);
      expect(runs[0]).toMatchObject({ missing: 0, closed: [], people: 5 });
      expect(runs[0].savedCharacters).toBe(runs[0].edits);
      // An edit is sent on only after a check that started after it arrived.
      expect(runs[0].quiet.p50).toBeGreaterThanOrEqual(59);
      expect(runs[0].firstDelivery.p50).toBeGreaterThanOrEqual(59);

      const slow = await once(310);
      expect(slow.verdict).not.toBe('pass');
      expect(slow.runs[0].firstDelivery.p50).toBeGreaterThanOrEqual(309);
      // A slow check must not hide in the figure for the network.
      expect(slow.runs[0].networkSamples).toBeGreaterThan(0);
      expect(slow.runs[0].networkMs).toBeLessThan(150);
      expect(slow.runs[0].waitAtMostMs).toBeGreaterThanOrEqual(300);
      expect(slow.runs[0].cursors.count).toBeGreaterThan(0);
      expect(slow.runs[0].cursors.p50).toBeLessThan(slow.runs[0].firstDelivery.p50 - 100);
      expect(slow.runs[0].route.count).toBeGreaterThan(0);
    } finally {
      await worker.stop();
    }
  });
});
