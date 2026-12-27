import { ProcessManager } from './ProcessManager.js';

export interface FailedSpec {
  name: string;
  message: string;
  file?: string;
  line?: number;
}

export interface TestResult {
  passed: boolean;
  failedSpecs: FailedSpec[];
  /** The reason why there is no result, so nobody tries to repair the code for it. */
  notRun?: string;
}

const NOT_INSTALLED =
  "The project's test tool is not installed. Install the packages on your computer first, because the sandbox has no network.";

/**
 * The test command for the text of a `package.json`. Vitest is the default. The sandbox has no
 * network, and without `--offline` npx would try for over a minute to download a missing tool.
 */
export function testCommandFor(packageJson: string | null): string[] {
  let deps: Record<string, unknown> = {};
  try {
    const pkg = JSON.parse(packageJson ?? '{}');
    deps = { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    // The default applies.
  }
  if (!deps['vitest'] && deps['jest']) return ['npx', '--offline', 'jest', '--json'];
  if (!deps['vitest'] && deps['mocha']) return ['npx', '--offline', 'mocha', '--reporter=json'];
  return ['npx', '--offline', 'vitest', 'run', '--reporter=json'];
}

export class TestRunner {
  constructor(private processManager: ProcessManager) {}

  public async runTests(containerId: string, cwd: string = '/workspace'): Promise<TestResult> {
    const pkgJsonResult = await this.processManager.execCommand(
      containerId,
      ['cat', 'package.json'],
      { cwd }
    );
    const cmd = testCommandFor(pkgJsonResult.exitCode === 0 ? pkgJsonResult.stdout : null);
    const testResult = await this.processManager.execCommand(containerId, cmd, { cwd });

    return this.parseOutput(testResult.stdout, testResult.stderr, testResult.exitCode);
  }

  public parseOutput(stdout: string, stderr: string, exitCode: number): TestResult {
    const failedSpecs: FailedSpec[] = [];
    const combinedOutput = stdout + '\n' + stderr;

    let parsedJson: any = null;
    const match = combinedOutput.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        parsedJson = JSON.parse(match[0]);
      } catch (e) {
        // failed to parse
      }
    }

    if (parsedJson) {
      const testResults = parsedJson.testResults || [];
      for (const tr of testResults) {
        const assertions = tr.assertionResults || [];
        for (const a of assertions) {
          if (a.status === 'failed') {
            const message = a.failureMessages
              ? Array.isArray(a.failureMessages)
                ? a.failureMessages.join('\n')
                : a.failureMessages
              : '';
            failedSpecs.push({
              name: a.title || tr.name || 'Unknown test',
              message,
              file: tr.name,
            });
          }
        }

        if (assertions.length === 0 && (tr.status === 'failed' || tr.message)) {
          failedSpecs.push({
            name: tr.name || 'Unknown test',
            message: tr.message || 'Test failed',
            file: tr.name,
          });
        }
      }
    }

    for (const failure of Array.isArray(parsedJson?.failures) ? parsedJson.failures : []) {
      failedSpecs.push({
        name: failure.fullTitle || failure.title || 'Unknown test',
        message: failure.err?.stack || failure.err?.message || 'Test failed',
        file: failure.file ?? undefined,
      });
    }

    // Also if there is a report without a failed test, such as for an error outside of the tests.
    if (failedSpecs.length === 0 && exitCode !== 0) {
      if (/\bENOTCACHED\b/.test(stderr))
        return { passed: false, failedSpecs, notRun: NOT_INSTALLED };
      failedSpecs.push({
        name: 'Execution Failed',
        message: combinedOutput.substring(0, 1000).trim(),
      });
    }

    return {
      passed: exitCode === 0 && failedSpecs.length === 0,
      failedSpecs,
    };
  }
}
