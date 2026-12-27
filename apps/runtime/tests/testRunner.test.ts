import { describe, it, expect, vi } from 'vitest';
import { TestRunner } from '../src/process/TestRunner.js';
import { ProcessManager } from '../src/process/ProcessManager.js';

describe('TestRunner', () => {
  it('should parse failing test output correctly', () => {
    // Mock ProcessManager
    const processManager = new ProcessManager({} as any);
    const runner = new TestRunner(processManager);

    const vitestJsonOutput = JSON.stringify({
      success: false,
      testResults: [
        {
          name: 'src/app.test.ts',
          status: 'failed',
          assertionResults: [
            {
              title: 'should render correctly',
              status: 'failed',
              failureMessages: ['Expected true to be false'],
            },
            {
              title: 'should compute value',
              status: 'passed',
              failureMessages: [],
            },
          ],
        },
      ],
    });

    const result = runner.parseOutput(vitestJsonOutput, '', 1);

    expect(result.passed).toBe(false);
    expect(result.failedSpecs).toHaveLength(1);
    expect(result.failedSpecs[0]).toEqual({
      name: 'should render correctly',
      message: 'Expected true to be false',
      file: 'src/app.test.ts',
    });
  });

  it('should parse jest format failing output correctly', () => {
    const processManager = new ProcessManager({} as any);
    const runner = new TestRunner(processManager);

    const jestJsonOutput = JSON.stringify({
      success: false,
      testResults: [
        {
          name: '/workspace/src/utils.test.ts',
          status: 'failed',
          message: 'SyntaxError: Unexpected token',
          assertionResults: [],
        },
      ],
    });

    const result = runner.parseOutput(jestJsonOutput, '', 1);

    expect(result.passed).toBe(false);
    expect(result.failedSpecs).toHaveLength(1);
    expect(result.failedSpecs[0]).toEqual({
      name: '/workspace/src/utils.test.ts',
      message: 'SyntaxError: Unexpected token',
      file: '/workspace/src/utils.test.ts',
    });
  });

  const parse = (stdout: string, stderr: string, exitCode: number) =>
    new TestRunner({} as ProcessManager).parseOutput(stdout, stderr, exitCode);

  it('names the failed tests of Mocha (BUG-097)', () => {
    const report = {
      stats: { tests: 2, failures: 1 },
      tests: [{ title: 'adds' }, { title: 'subtracts' }],
      failures: [
        {
          title: 'subtracts',
          fullTitle: 'math subtracts',
          file: '/workspace/test/math.js',
          err: { message: '1 == 2', stack: 'AssertionError: 1 == 2' },
        },
      ],
      passes: [{ title: 'adds' }],
    };
    expect(parse(JSON.stringify(report), '', 1)).toEqual({
      passed: false,
      failedSpecs: [
        {
          name: 'math subtracts',
          message: 'AssertionError: 1 == 2',
          file: '/workspace/test/math.js',
        },
      ],
    });
  });

  it('gives a reason if the run fails although every test passed (BUG-097)', () => {
    const report = JSON.stringify({ success: false, testResults: [] });
    const result = parse(report, 'Error: Unhandled rejection', 1);
    expect(result.passed).toBe(false);
    expect(result.failedSpecs[0].message).toContain('Unhandled rejection');
  });

  it('does not report a missing test tool as a failed test (BUG-096)', () => {
    const result = parse('', 'npm error code ENOTCACHED\nnpm error request to … failed', 1);
    expect(result).toMatchObject({ passed: false, failedSpecs: [] });
    expect(result.notRun).toContain('not installed');
  });

  it('should fallback if no JSON is found', () => {
    const processManager = new ProcessManager({} as any);
    const runner = new TestRunner(processManager);

    const result = runner.parseOutput('Error running tests\nCommand failed', '', 1);

    expect(result.passed).toBe(false);
    expect(result.failedSpecs).toHaveLength(1);
    expect(result.failedSpecs[0].name).toBe('Execution Failed');
    expect(result.failedSpecs[0].message).toBe('Error running tests\nCommand failed');
  });

  it('should return passed true for successful tests', () => {
    const processManager = new ProcessManager({} as any);
    const runner = new TestRunner(processManager);

    const result = runner.parseOutput(JSON.stringify({ success: true, testResults: [] }), '', 0);

    expect(result.passed).toBe(true);
    expect(result.failedSpecs).toHaveLength(0);
  });

  it('auto-detects vitest, jest, and mocha from package.json and handles invalid package.json', async () => {
    const execCommand = vi.fn();
    const runner = new TestRunner({ execCommand } as unknown as ProcessManager);

    execCommand
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: JSON.stringify({ devDependencies: { vitest: '^2.0.0' } }),
        stderr: '',
      })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: JSON.stringify({ success: true, testResults: [] }),
        stderr: '',
      });
    const vitestRes = await runner.runTests('cid-1');
    expect(vitestRes.passed).toBe(true);
    expect(execCommand).toHaveBeenNthCalledWith(
      2,
      'cid-1',
      ['npx', '--offline', 'vitest', 'run', '--reporter=json'],
      {
        cwd: '/workspace',
      }
    );

    execCommand
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: JSON.stringify({ dependencies: { jest: '^29.0.0' } }),
        stderr: '',
      })
      .mockResolvedValueOnce({
        exitCode: 1,
        stdout: 'not-json',
        stderr: '',
      });
    const jestRes = await runner.runTests('cid-2', '/app');
    expect(jestRes.passed).toBe(false);
    expect(execCommand).toHaveBeenNthCalledWith(
      4,
      'cid-2',
      ['npx', '--offline', 'jest', '--json'],
      {
        cwd: '/app',
      }
    );

    execCommand
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: JSON.stringify({ devDependencies: { mocha: '^10.0.0' } }),
        stderr: '',
      })
      .mockResolvedValueOnce({
        exitCode: 1,
        stdout: JSON.stringify({
          testResults: [
            {
              assertionResults: [{ status: 'failed', failureMessages: 'string failure message' }],
            },
          ],
        }),
        stderr: '',
      });
    const mochaRes = await runner.runTests('cid-3');
    expect(mochaRes.failedSpecs[0]).toEqual({
      name: 'Unknown test',
      message: 'string failure message',
      file: undefined,
    });
    expect(execCommand).toHaveBeenNthCalledWith(
      6,
      'cid-3',
      ['npx', '--offline', 'mocha', '--reporter=json'],
      {
        cwd: '/workspace',
      }
    );

    execCommand
      .mockResolvedValueOnce({ exitCode: 0, stdout: '{malformed', stderr: '' })
      .mockResolvedValueOnce({ exitCode: 1, stdout: '{invalid json}', stderr: '' });
    const fallbackRes = await runner.runTests('cid-4');
    expect(fallbackRes.passed).toBe(false);
    expect(execCommand).toHaveBeenNthCalledWith(
      8,
      'cid-4',
      ['npx', '--offline', 'vitest', 'run', '--reporter=json'],
      {
        cwd: '/workspace',
      }
    );
  });
});
