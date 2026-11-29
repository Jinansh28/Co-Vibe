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
      ['npx', 'vitest', 'run', '--reporter=json'],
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
    expect(execCommand).toHaveBeenNthCalledWith(4, 'cid-2', ['npx', 'jest', '--json'], {
      cwd: '/app',
    });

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
    expect(execCommand).toHaveBeenNthCalledWith(6, 'cid-3', ['npx', 'mocha', '--reporter=json'], {
      cwd: '/workspace',
    });

    execCommand
      .mockResolvedValueOnce({ exitCode: 0, stdout: '{malformed', stderr: '' })
      .mockResolvedValueOnce({ exitCode: 1, stdout: '{invalid json}', stderr: '' });
    const fallbackRes = await runner.runTests('cid-4');
    expect(fallbackRes.passed).toBe(false);
    expect(execCommand).toHaveBeenNthCalledWith(
      8,
      'cid-4',
      ['npx', 'vitest', 'run', '--reporter=json'],
      {
        cwd: '/workspace',
      }
    );
  });
});
