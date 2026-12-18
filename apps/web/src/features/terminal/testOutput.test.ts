import { describe, expect, it } from 'vitest';
import { summarizeTestOutput } from './testOutput.js';
describe('test runner output presentation', () => {
  it('extracts only reported Vitest counts, duration and safe source locations', () => {
    const result = summarizeTestOutput(
      [
        {
          stream: 'stdout',
          chunk:
            'Test Files 1 failed | 2 passed (3)\nTests 2 failed | 4 passed (6)\nDuration 1.23s\nFAIL src/a.test.ts > assertion\n',
        },
        { stream: 'stderr', chunk: 'at src/a.test.ts:12:5\nat /private/unrelated.ts:1:1\n' },
      ],
      ['src/a.test.ts']
    );
    expect(result).toMatchObject({
      passed: 4,
      failed: 2,
      suites: '1 failed | 2 passed (3)',
      duration: '1.23s',
    });
    expect(result.locations).toContainEqual({ file: 'src/a.test.ts', line: 12, column: 5 });
    expect(result.locations.some((location) => location.file.includes('private'))).toBe(false);
  });
  it('recognizes Jest totals and never invents a count for opaque output', () => {
    expect(
      summarizeTestOutput(
        [{ stream: 'stdout', chunk: 'Tests: 3 passed, 3 total\nTime: 2.345 s' }],
        []
      )
    ).toMatchObject({ passed: 3, failed: 0, duration: '2.345 s' });
    expect(
      summarizeTestOutput([{ stream: 'stdout', chunk: 'some command output' }], []).passed
    ).toBeUndefined();
    expect(
      summarizeTestOutput([{ stream: 'stderr', chunk: 'No test files found' }], []).noTests
    ).toBe(true);
    expect(
      summarizeTestOutput([{ stream: 'stderr', chunk: 'sh: vitest: not found' }], [])
        .runnerUnavailable
    ).toBe(true);
  });
  it('reads the Node test runner TAP summary and reports an empty suite', () => {
    const result = summarizeTestOutput(
      [
        {
          stream: 'stdout',
          chunk: '# tests 2\n# pass 1\n# fail 1\n# skipped 0\n# duration_ms 100.42\n',
        },
      ],
      []
    );
    expect(result).toMatchObject({ passed: 1, failed: 1, skipped: 0, duration: '0.10 s' });
    expect(
      summarizeTestOutput([{ stream: 'stdout', chunk: '# tests 0\n# pass 0\n# fail 0\n' }], [])
        .noTests
    ).toBe(true);
  });
});
