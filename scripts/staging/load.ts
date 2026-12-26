import fs from 'node:fs';
import path from 'node:path';
import { GuardError, mismatch, requireVar, rootDir } from '../lib/guard.ts';
import type { StagingManifest } from '../lib/manifest.ts';
import { requireSecretKey } from './testResources.ts';
import { checkPublishableKey } from './web.ts';

type Vars = Record<string, string | undefined>;

export const LOAD_RESULTS = path.join(rootDir, 'staging-results');
export const LOAD_PLANS = ['probe', 'five', 'twenty'] as const;

export function loadPlanName(value: string | undefined): (typeof LOAD_PLANS)[number] {
  const name = LOAD_PLANS.find((item) => item === value);
  if (!name) throw mismatch(`Choose --plan=${LOAD_PLANS.join(', --plan=')}`);
  return name;
}

/** Every address comes from the manifest. The load test needs no key of an AI model. */
export function loadTarget(manifest: StagingManifest, env: Vars) {
  return {
    evidence: 'HOSTED' as const,
    projectRef: manifest.supabase.projectRef,
    supabase: manifest.supabase.url,
    secretKey: requireSecretKey(env),
    publishableKey: checkPublishableKey(requireVar(env, 'STAGING_SUPABASE_PUBLISHABLE_KEY')),
    api: manifest.cloudflare.workerUrl,
    identities: manifest.testIdentities,
  };
}

/** Creates disposable accounts, loads one room for each run, and removes exactly these accounts. */
export async function runLoadTest(
  target: ReturnType<typeof loadTarget>,
  planName: (typeof LOAD_PLANS)[number],
  commit: string
): Promise<void> {
  // Loaded late, so that no other staging command loads test code.
  const { createFixture } = await import('../../tests/acceptance/fixture.ts');
  const { loadScenario } = await import('../../tests/acceptance/load/scenario.ts');
  const { describeRun, PLANS } = await import('../../tests/acceptance/load/plans.ts');
  const { plan, runs, decides } = PLANS[planName];
  const startedAt = new Date().toISOString();
  const fixture = await createFixture(target);
  const finished: object[] = [];
  let verdict = 'failed';
  try {
    ({ verdict } = await loadScenario(fixture, plan, runs, (run) => {
      finished.push(run);
      console.log(describeRun(run));
    }));
  } finally {
    // Numbers only, so the file names no account, project or workspace.
    fs.mkdirSync(LOAD_RESULTS, { recursive: true });
    const file = path.join(LOAD_RESULTS, `load-${planName}-${startedAt.replace(/\W/g, '')}.json`);
    const report = { evidence: target.evidence, plan: planName, commit, startedAt, verdict };
    fs.writeFileSync(
      file,
      `${JSON.stringify({ ...report, settings: plan, runs: finished }, null, 2)}\n`
    );
    await fixture.cleanup();
  }
  console.log(`${target.evidence} load test ${planName}: ${verdict}`);
  if (!decides) console.log('The probe never decides BUG-026');
  if (verdict !== 'pass') throw new GuardError('failed', `The load test did not pass: ${verdict}`);
}
