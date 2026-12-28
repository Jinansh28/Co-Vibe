import type { LoadPlan, LoadResult, Verdict } from './roomLoad.ts';

const TIMES = { editsPerSecond: 5, quietMs: 30_000, warmupMs: 60_000, settleMs: 15_000 };
const FULL = { ...TIMES, measuredMs: 300_000, windowMs: 30_000 };

/** The only hosted load runs. `probe` finds out whether a long, busy room is cut off at all. */
export const PLANS: Record<string, { runs: number; plan: LoadPlan; decides: boolean }> = {
  probe: {
    runs: 1,
    decides: false,
    plan: { ...TIMES, people: 20, warmupMs: 10_000, measuredMs: 110_000, windowMs: 30_000 },
  },
  five: { runs: 3, decides: true, plan: { ...FULL, people: 5 } },
  twenty: { runs: 3, decides: true, plan: { ...FULL, people: 20 } },
};

export interface LoadRun extends LoadResult {
  /** Characters in the saved document that a new person receives afterwards. */
  savedCharacters: number;
}

/** The worst run decides. Runs are never averaged, and a missing run is not a pass. */
export function overall(runs: LoadRun[], expected: number): Verdict {
  const order: Verdict[] = ['failed', 'invalid', 'not_conclusive', 'pass'];
  const worst = order.find((verdict) => runs.some((run) => run.verdict === verdict)) ?? 'invalid';
  return worst === 'pass' && runs.length !== expected ? 'invalid' : worst;
}

/** Numbers only. It names no account, project or workspace. */
export function describeRun(run: LoadRun): string {
  const line = (name: string, { count, p50, p95, p99, max, late }: LoadRun['quiet']) =>
    `  ${name.padEnd(23)} ${String(count).padStart(7)}  p50 ${p50}  p95 ${p95}  p99 ${p99}  max ${max}  300 ms or more: ${late}`;
  return [
    `${run.people} people, ${run.edits} edits: ${run.verdict.toUpperCase()}${run.reasons.length ? ` (${run.reasons.join('; ')})` : ''}`,
    `  fastest network        ${run.networkMs} ms`,
    `  permission wait, p95   at most ${run.waitAtMostMs} ms`,
    line('one edit alone', run.quiet),
    line('first other person', run.firstDelivery),
    line('every other person', run.everyDelivery),
    line('cursor, without a check', run.cursors),
    line('network alone', run.route),
    line('lateness of this test', run.scheduleDelay),
    `  slowest part, p95      ${run.slowestWindowP95} ms`,
    `  saved                  ${run.savedCharacters} of ${run.edits} edits`,
    `  slow parts of 5 s      ${run.slowParts.length}`,
    ...run.slowParts.map(
      ({ second, edits, cursors, route }) =>
        `    from second ${String(second).padStart(3)}      p95 of edits ${edits}, cursors ${cursors}, network ${route} ms`
    ),
  ].join('\n');
}
