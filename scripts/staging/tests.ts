import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  childEnv,
  GuardError,
  mismatch,
  missing,
  redact,
  requireVar,
  rootDir,
} from '../lib/guard.ts';
import type { StagingManifest } from '../lib/manifest.ts';
import { checkBuildRecord, checkPublishableKey, RECORD } from './web.ts';

type Vars = Record<string, string | undefined>;
type Fetch = typeof fetch;

export const SUMMARY = path.join(rootDir, 'staging-results/summary.json');
/** Hosted scenarios in hosted-release.spec.ts. Fewer results than this is a failure. */
export const HOSTED_TESTS = 4;

async function getJson(fetchFn: Fetch, url: string): Promise<any> {
  try {
    const response = await fetchFn(url, {
      headers: { 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(15_000),
    });
    return await response.json();
  } catch {
    return null;
  }
}

/** The Worker says what it is. Its address alone does not prove the environment or the version. */
export async function checkWorkerHealth(
  manifest: StagingManifest,
  commit: string | null,
  fetchFn: Fetch = fetch
): Promise<void> {
  const health = await getJson(fetchFn, `${manifest.cloudflare.workerUrl}/api/v1/health`);
  if (!health) throw missing('The staging Worker did not answer its health check');
  if (health.environment !== 'staging') throw mismatch('The Worker does not report staging');
  if (health.status !== 'ok') {
    throw new GuardError(
      'failed',
      'The staging Worker is not healthy. Its database may be paused or not migrated'
    );
  }
  if (commit && health.commit !== commit) throw mismatch('The Worker runs another commit');
}

export async function checkDeployedWeb(
  manifest: StagingManifest,
  commit: string,
  fetchFn: Fetch = fetch
): Promise<void> {
  checkBuildRecord(await getJson(fetchFn, `${manifest.web.origin}/${RECORD}`), manifest, commit);
}

export function hostedSettings(manifest: StagingManifest, env: Vars) {
  const secret = requireVar(env, 'STAGING_SUPABASE_SECRET_KEY');
  if (!/^sb_secret_[\w-]{10,}$/.test(secret)) {
    throw mismatch('STAGING_SUPABASE_SECRET_KEY must be a new sb_secret_ key');
  }
  return {
    COVIBE_HOSTED_RELEASE: '1',
    COVIBE_HOSTED_TARGET: manifest.environment,
    E2E_BASE_URL: manifest.web.origin,
    STAGING_SUPABASE_SECRET_KEY: secret,
    STAGING_SUPABASE_PUBLISHABLE_KEY: checkPublishableKey(
      requireVar(env, 'STAGING_SUPABASE_PUBLISHABLE_KEY')
    ),
    STAGING_GEMINI_API_KEY: requireVar(env, 'STAGING_GEMINI_API_KEY'),
  };
}

export interface TestSummary {
  environment: 'staging';
  commit: string;
  passed: boolean;
  tests: Array<{ title: string; status: string; seconds: number }>;
}

/** Keeps names, results and times only. Error text can hold tokens, addresses and test data. */
export function summarize(report: any, commit: string): TestSummary {
  const tests: TestSummary['tests'] = [];
  const visit = (suite: any) => {
    for (const spec of suite?.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const results = test.results ?? [];
        const status = results.at(-1)?.status ?? 'skipped';
        const milliseconds = results.reduce((sum: number, r: any) => sum + (r.duration ?? 0), 0);
        tests.push({
          title: redact(String(spec.title)),
          status: results.length > 1 && status === 'passed' ? 'flaky' : status,
          seconds: Math.round(milliseconds / 100) / 10,
        });
      }
    }
    for (const child of suite?.suites ?? []) visit(child);
  };
  for (const suite of report?.suites ?? []) visit(suite);
  return {
    environment: 'staging',
    commit,
    passed:
      tests.length >= HOSTED_TESTS &&
      tests.every((test) => test.status === 'passed') &&
      !report?.errors?.length,
    tests,
  };
}

export function runHostedTests(manifest: StagingManifest, commit: string, env: Vars): void {
  const settings = hostedSettings(manifest, env);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-hosted-'));
  try {
    const reportFile = path.join(dir, 'report.json');
    const result = spawnSync(
      process.execPath,
      [
        path.join(rootDir, 'node_modules/@playwright/test/cli.js'),
        'test',
        '-c',
        'tests/e2e/playwright.config.ts',
        'hosted-release',
        '--reporter=json',
        '--retries=0',
        `--output=${path.join(dir, 'output')}`,
      ],
      {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: childEnv({ ...settings, PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile }, env),
      }
    );
    let report: unknown = null;
    try {
      report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    } catch {
      // An unreadable report has no tests, so the summary below fails.
    }
    const summary = summarize(report, commit);
    fs.mkdirSync(path.dirname(SUMMARY), { recursive: true });
    fs.writeFileSync(SUMMARY, `${JSON.stringify(summary, null, 2)}\n`);
    for (const test of summary.tests) {
      console.log(`${test.status.toUpperCase().padEnd(8)} ${test.seconds}s  ${test.title}`);
    }
    if (!summary.passed || result.status !== 0) {
      throw new GuardError(
        'failed',
        `Hosted tests did not all pass. ${summary.tests.length} of at least ${HOSTED_TESTS} reported. ` +
          'Test accounts may remain if cleanup failed'
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
