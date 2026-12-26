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
}

/** The test command for the text of a `package.json`. Vitest is the default. */
export function testCommandFor(packageJson: string | null): string[] {
  let deps: Record<string, unknown> = {};
  try {
    const pkg = JSON.parse(packageJson ?? '{}');
    deps = { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    // The default applies.
  }
  if (!deps['vitest'] && deps['jest']) return ['npx', 'jest', '--json'];
  if (!deps['vitest'] && deps['mocha']) return ['npx', 'mocha', '--reporter=json'];
  return ['npx', 'vitest', 'run', '--reporter=json'];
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

    if (!parsedJson && exitCode !== 0) {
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
