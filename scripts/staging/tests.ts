import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  childEnv,
  GuardError,
  mismatch,
  missing,
  redact,
  refuseOverride,
  requireVar,
  rootDir,
} from '../lib/guard.ts';
import type { Manifest, StagingManifest } from '../lib/manifest.ts';
import { requireSecretKey, unfinishedSince } from './testResources.ts';
import { checkBuildRecord, checkPublishableKey, RECORD } from './web.ts';

type Vars = Record<string, string | undefined>;
type Fetch = typeof fetch;

/**
 * The approved sandbox image. Docker finds it by the digest, so a tag that moved cannot replace it.
 * It is not in the manifest, because the published web build records the checksum of the manifest.
 */
export const SANDBOX_IMAGE =
  'node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e';

export const SUMMARY = path.join(rootDir, 'staging-results/summary.json');
/** Hosted tests, by file in tests/e2e. Fewer results than their total is a failure. */
export const HOSTED_FILES: Record<string, number> = {
  'hosted-release': 4,
  'hosted-member-removal': 1,
  'hosted-large-documents': 1,
  'hosted-failed-writes': 1,
  'hosted-runtimes': 2,
  'hosted-first-workspace': 1,
  'hosted-unfinished-answers': 1,
  'hosted-recent-fixes': 1,
  'hosted-runtime-fixes': 2,
};
export const HOSTED_TESTS = Object.values(HOSTED_FILES).reduce((sum, count) => sum + count, 0);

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
  manifest: Manifest,
  commit: string | null,
  fetchFn: Fetch = fetch
): Promise<void> {
  const health = await getJson(fetchFn, `${manifest.cloudflare.workerUrl}/api/v1/health`);
  if (!health) throw missing('The Worker did not answer its health check');
  if (health.environment !== manifest.environment) {
    throw mismatch(`The Worker does not report ${manifest.environment}`);
  }
  if (health.status !== 'ok') {
    throw new GuardError(
      'failed',
      'The Worker is not healthy. Its database may be paused or not migrated'
    );
  }
  if (commit && health.commit !== commit) throw mismatch('The Worker runs another commit');
}

export async function checkDeployedWeb(
  manifest: Manifest,
  commit: string,
  fetchFn: Fetch = fetch
): Promise<void> {
  checkBuildRecord(await getJson(fetchFn, `${manifest.web.origin}/${RECORD}`), manifest, commit);
}

export function hostedSettings(manifest: StagingManifest, env: Vars) {
  const secret = requireSecretKey(env);
  refuseOverride(env, 'SANDBOX_DOCKER_IMAGE', SANDBOX_IMAGE);
  return {
    COVIBE_HOSTED_RELEASE: '1',
    COVIBE_HOSTED_TARGET: manifest.environment,
    E2E_BASE_URL: manifest.web.origin,
    SANDBOX_DOCKER_IMAGE: SANDBOX_IMAGE,
    STAGING_SUPABASE_SECRET_KEY: secret,
    STAGING_SUPABASE_PUBLISHABLE_KEY: checkPublishableKey(
      requireVar(env, 'STAGING_SUPABASE_PUBLISHABLE_KEY')
    ),
    STAGING_GEMINI_API_KEY: requireVar(env, 'STAGING_GEMINI_API_KEY'),
  };
}

type Inspect = (image: string) => { status: number | null; stdout: string };

const inspectImage: Inspect = (image) =>
  spawnSync('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', image], {
    encoding: 'utf8',
    timeout: 30_000,
  });

export function checkSandboxImage(inspect: Inspect = inspectImage): void {
  const { status, stdout } = inspect(SANDBOX_IMAGE);
  if (status !== 0) {
    throw missing(
      `Docker does not run, or the approved image is missing. Get it: docker pull ${SANDBOX_IMAGE}`
    );
  }
  const [name, digest] = SANDBOX_IMAGE.split('@');
  let digests: unknown;
  try {
    digests = JSON.parse(stdout);
  } catch {
    digests = null;
  }
  if (!Array.isArray(digests) || !digests.includes(`${name.split(':')[0]}@${digest}`)) {
    throw mismatch('Docker reports another digest for the sandbox image');
  }
}

/** The hosted tests use this browser without a window, so that is what has to start. */
async function startBrowser(): Promise<void> {
  const { chromium } = await import('@playwright/test');
  await (await chromium.launch()).close();
}

async function requireFreePort(endpoint: string): Promise<void> {
  const { hostname, port } = new URL(endpoint);
  const server = net.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(port), hostname, resolve);
    });
  } catch {
    throw missing(`Port ${port} is not free. Stop the staging runtime on this computer first`);
  }
  await new Promise((resolve) => server.close(resolve));
}

/** What this computer needs. It is checked before the tests create the first account. */
export async function checkPrerequisites(
  manifest: StagingManifest,
  { image = inspectImage, browser = startBrowser } = {}
): Promise<void> {
  checkSandboxImage(image);
  await requireFreePort(manifest.runtime.endpoint);
  try {
    await browser();
  } catch {
    throw missing('The test browser does not start: pnpm exec playwright install chromium');
  }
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

/** The lines that tests report on purpose, such as a measured storage limit. */
export function measurements(report: any): string[] {
  const lines: string[] = [];
  const visit = (suite: any) => {
    for (const spec of suite?.specs ?? [])
      for (const test of spec.tests ?? [])
        for (const result of test.results ?? [])
          for (const { text } of result.stdout ?? []) lines.push(...String(text ?? '').split('\n'));
    for (const child of suite?.suites ?? []) visit(child);
  };
  for (const suite of report?.suites ?? []) visit(suite);
  return lines
    .filter((line) => /^HOSTED_[A-Z_]+: /.test(line))
    .map((line) => redact(line).slice(0, 400));
}

export function runHostedTests(manifest: StagingManifest, commit: string, env: Vars): void {
  const settings = hostedSettings(manifest, env);
  const startedAt = Date.now();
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
        ...Object.keys(HOSTED_FILES).map((name) => `${name}\\.spec\\.ts$`),
        '--reporter=json',
        '--retries=0',
        // Some tests need the runtime's fixed port, and staging limits password sign-ins.
        '--workers=1',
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
    for (const line of measurements(report)) console.log(line);
    // The journal is the evidence for cleanup. A test process that was killed reports nothing.
    const leftovers = unfinishedSince(manifest.supabase.projectRef, startedAt);
    if (leftovers) {
      console.log(`${leftovers} test resources may remain. List them: pnpm staging:test:leftovers`);
    }
    if (!summary.passed || result.status !== 0 || leftovers) {
      throw new GuardError(
        'failed',
        `Hosted tests did not all pass and clean up. ${summary.tests.length} of ${HOSTED_TESTS} reported`
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
