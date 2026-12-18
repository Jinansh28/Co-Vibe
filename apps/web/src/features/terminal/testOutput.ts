import type { TerminalLine, TerminalSession } from './useTerminalStore.js';

export function stripAnsi(text: string) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}
export interface TestLocation {
  file: string;
  line?: number;
  column?: number;
}
interface TestSummary {
  passed?: number;
  failed?: number;
  skipped?: number;
  suites?: string;
  duration?: string;
  locations: TestLocation[];
  noTests: boolean;
  runnerUnavailable: boolean;
}

export function summarizeTestOutput(lines: TerminalLine[], knownFiles: string[]): TestSummary {
  const output = ['stdout', 'stderr', 'system']
    .map((stream) =>
      stripAnsi(
        lines
          .filter((line) => line.stream === stream)
          .map((line) => line.chunk || '')
          .join('')
      )
    )
    .join('\n');
  const summary: TestSummary = { locations: [], noTests: false, runnerUnavailable: false };
  const testLines = [
    ...output.matchAll(
      /^\s*Tests\s*:?\s*((?:\d+\s+(?:failed|passed|skipped|pending|todo|total))(?:[^\n]*))$/gim
    ),
  ];
  const text = testLines[testLines.length - 1]?.[1];
  if (text) {
    const counts = (label: string) => {
      const match = text.match(new RegExp('(\\d+)\\s+' + label + '\\b', 'i'));
      return match ? Number(match[1]) : undefined;
    };
    summary.passed = counts('passed');
    summary.failed = counts('failed');
    summary.skipped = counts('skipped') ?? counts('pending');
    // A runner sometimes omits zero counts. Only infer zero from a complete total.
    const total = counts('total');
    const parenthetical = text.match(/\((\d+)\)\s*$/);
    const reportedTotal = total ?? (parenthetical ? Number(parenthetical[1]) : undefined);
    if (
      reportedTotal !== undefined &&
      reportedTotal ===
        (summary.passed || 0) +
          (summary.failed || 0) +
          (summary.skipped || 0) +
          (counts('todo') || 0)
    ) {
      summary.passed ??= 0;
      summary.failed ??= 0;
    }
  }
  // Node's built-in runner emits TAP totals, while Mocha emits its own summary.
  if (!text) {
    const lastCount = (pattern: RegExp) => {
      const matches = [...output.matchAll(pattern)];
      return matches.length ? Number(matches[matches.length - 1][1]) : undefined;
    };
    summary.passed =
      lastCount(/^# pass (\d+)\s*$/gm) ?? lastCount(/^\s*(\d+) passing(?:\s*\([^\n]*\))?\s*$/gm);
    summary.failed = lastCount(/^# fail (\d+)\s*$/gm) ?? lastCount(/^\s*(\d+) failing\s*$/gm);
    summary.skipped = lastCount(/^# skipped (\d+)\s*$/gm);
    const tapDuration = [...output.matchAll(/^# duration_ms (\d+(?:\.\d+)?)\s*$/gm)].at(-1)?.[1];
    if (tapDuration) summary.duration = (Number(tapDuration) / 1000).toFixed(2) + ' s';
  }
  const suites = [...output.matchAll(/^\s*(?:Test Files|Test Suites)\s*:?\s*(\d+[^\n]*)$/gim)];
  summary.suites = suites[suites.length - 1]?.[1]?.trim();
  const times = [
    ...output.matchAll(
      /^\s*(?:Duration|Time)\s*:?\s*(\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds|m|min))\b/gim
    ),
  ];
  summary.duration = times[times.length - 1]?.[1] ?? summary.duration;
  summary.noTests =
    /No test files found|No tests found|^# tests 0$|Error: no test specified|Missing script:\s*["']?test/im.test(
      output
    );
  summary.runnerUnavailable =
    /\b(?:vitest|jest|mocha|npm|npx)\b[^\r\n]*(?:not found|not recognized|cannot find module)|command not found/i.test(
      output
    );
  const allowed = new Set(knownFiles.map((file) => file.replace(/\\/g, '/')));
  const seen = new Set<string>();
  function add(raw: string, line?: number, column?: number) {
    const file = raw
      .replace(/\\/g, '/')
      .replace(/^file:\/\/\/workspace\//, '')
      .replace(/^\/workspace\//, '')
      .replace(/^\.\//, '');
    if (!allowed.has(file)) return;
    const key = file + ':' + (line ?? '') + ':' + (column ?? '');
    if (seen.has(key)) return;
    seen.add(key);
    summary.locations.push({ file, line, column });
  }
  for (const match of output.matchAll(
    /(?:^|\s|\()([^\s()]+?):([1-9]\d*):([1-9]\d*)(?=\s|\)|$)/gm
  )) {
    add(match[1], Number(match[2]), Number(match[3]));
  }
  for (const match of output.matchAll(/^\s*FAIL\s+([^\s]+)(?:\s|$)/gm)) add(match[1]);
  return summary;
}

export function sessionStatus(session?: TerminalSession): string {
  if (!session) return 'Idle';
  if (session.isRunning) return session.executionId ? 'Running' : 'Starting';
  if (session.outcome?.kind === 'error') return 'Execution error';
  if (session.outcome?.kind === 'stopped') return 'Stopped';
  if (session.outcome?.kind === 'exited') return 'Exited ' + session.outcome.exitCode;
  const exit = [...session.lines].reverse().find((line) => line.stream === 'exit');
  return exit && Number.isInteger(exit.exitCode) ? 'Exited ' + exit.exitCode : 'Idle';
}
