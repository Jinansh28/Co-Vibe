import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  confirmTarget,
  currentCommit,
  GuardError,
  isEntrypoint,
  missing,
  option,
  requireCleanTree,
  runCommand,
  selectEnvironment,
  showTarget,
} from './lib/guard.ts';
import { loadManifest, type StagingManifest } from './lib/manifest.ts';
import { migrateStaging } from './staging/database.ts';
import { loadPlanName, loadTarget, runLoadTest } from './staging/load.ts';
import { loadRuntimeSettings, startRuntime } from './staging/runtime.ts';
import {
  cleanUp,
  inspectLeftovers,
  printLeftovers,
  reader,
  stagingProject,
} from './staging/testResources.ts';
import {
  checkDeployedWeb,
  checkPrerequisites,
  checkWorkerHealth,
  hostedSettings,
  runHostedTests,
} from './staging/tests.ts';
import {
  buildWeb,
  checkBuildRecord,
  distDir,
  filesChecksum,
  readBuildRecord,
  scanBuild,
} from './staging/web.ts';
import {
  checkSecretsFile,
  checkWranglerConfig,
  readWranglerConfig,
  runWrangler,
  STAGING_CONFIG,
  verifyAccount,
  wranglerRunner,
} from './staging/wrangler.ts';

const CONFIG = ['--config', STAGING_CONFIG];

const workerTarget = (manifest: StagingManifest, commit: string) => ({
  environment: manifest.environment,
  account: manifest.cloudflare.accountId,
  worker: manifest.cloudflare.workerName,
  address: manifest.cloudflare.workerUrl,
  database: manifest.supabase.projectRef,
  storage: `sqlite, ${manifest.cloudflare.migrationTags.join(', ')}`,
  commit,
});

/** Bundles the Worker and compares its configuration. It uploads nothing. */
async function planWorker(manifest: StagingManifest, commit: string) {
  checkWranglerConfig(await readWranglerConfig(), manifest);
  const run = wranglerRunner(manifest);
  verifyAccount(run, manifest);
  showTarget('Staging Worker', workerTarget(manifest, commit));
  const outdir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-worker-'));
  try {
    runWrangler(run, ['deploy', '--dry-run', '--outdir', outdir, ...CONFIG], 'The dry run');
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
  return run;
}

async function waitForDeployment(check: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      return await check();
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
}

/** Options besides --target. Every other command refuses any option. */
const OPTIONS: Record<string, string[]> = { 'test:cleanup': ['id'], load: ['plan'] };

export const commands: Record<
  string,
  (manifest: StagingManifest, args: string[]) => Promise<void>
> = {
  async check(manifest) {
    checkWranglerConfig(await readWranglerConfig(), manifest);
    showTarget('Staging configuration is complete and consistent', {
      ...workerTarget(manifest, currentCommit()),
      web: `${manifest.cloudflare.pagesProject}, ${manifest.web.origin}`,
      runtime: manifest.runtime.endpoint,
    });
  },

  async 'worker:plan'(manifest) {
    await planWorker(manifest, currentCommit());
  },

  async 'worker:deploy'(manifest) {
    const commit = requireCleanTree();
    const secrets = process.env.STAGING_SECRETS_FILE;
    const secretsFile = secrets ? checkSecretsFile(secrets) : undefined;
    const run = await planWorker(manifest, commit);
    console.log('A deployment that adds a storage migration cannot be rolled back past it.');
    await confirmTarget(manifest.cloudflare.workerName);
    runWrangler(
      run,
      [
        'deploy',
        '--strict',
        '--message',
        commit,
        '--var',
        `DEPLOY_COMMIT:${commit}`,
        ...(secretsFile ? ['--secrets-file', secretsFile] : []),
        ...CONFIG,
      ],
      'The staging Worker deployment'
    );
    await waitForDeployment(() => checkWorkerHealth(manifest, commit));
    console.log('The staging Worker is healthy and runs this commit');
  },

  async 'web:build'(manifest) {
    const commit = requireCleanTree();
    showTarget('Staging web build', {
      environment: manifest.environment,
      database: manifest.supabase.projectRef,
      worker: manifest.cloudflare.workerUrl,
      runtime: manifest.runtime.endpoint,
      commit,
    });
    buildWeb(manifest, commit);
  },

  async 'web:deploy'(manifest) {
    const commit = requireCleanTree();
    checkBuildRecord(readBuildRecord(), manifest, commit, filesChecksum(distDir));
    scanBuild(distDir, manifest);
    const run = wranglerRunner(manifest);
    verifyAccount(run, manifest);
    showTarget('Staging web deployment', {
      environment: manifest.environment,
      account: manifest.cloudflare.accountId,
      project: manifest.cloudflare.pagesProject,
      address: manifest.web.origin,
      commit,
    });
    await confirmTarget(manifest.cloudflare.pagesProject);
    runWrangler(
      run,
      [
        'pages',
        'deploy',
        distDir,
        `--project-name=${manifest.cloudflare.pagesProject}`,
        `--branch=${manifest.cloudflare.pagesBranch}`,
        `--commit-hash=${commit}`,
      ],
      'The staging web deployment'
    );
    await waitForDeployment(() => checkDeployedWeb(manifest, commit));
    console.log('The staging site serves this build');
  },

  'db:plan': (manifest) => migrateStaging(manifest, 'plan'),
  'db:migrate': (manifest) => {
    requireCleanTree();
    return migrateStaging(manifest, 'migrate');
  },

  async runtime(manifest) {
    const settings = loadRuntimeSettings(manifest);
    await checkWorkerHealth(manifest, null);
    showTarget('Staging runtime', {
      environment: manifest.environment,
      worker: manifest.cloudflare.workerUrl,
      address: manifest.runtime.endpoint,
      workspaces: settings.BASE_WORKSPACE_ROOT,
    });
    await startRuntime(settings);
  },

  async test(manifest) {
    const commit = requireCleanTree();
    const settings = hostedSettings(manifest, process.env);
    await checkPrerequisites(manifest);
    await checkWorkerHealth(manifest, commit);
    await checkDeployedWeb(manifest, commit);
    showTarget('Hosted staging tests (these create and delete test accounts)', {
      environment: manifest.environment,
      database: manifest.supabase.projectRef,
      worker: manifest.cloudflare.workerUrl,
      web: manifest.web.origin,
      sandbox: settings.SANDBOX_DOCKER_IMAGE,
      commit,
    });
    await confirmTarget(manifest.environment);
    runHostedTests(manifest, commit, process.env);
  },

  /** BUG-026: how long edits wait for their permission check while 5 or 20 people type. */
  async load(manifest, args) {
    const plan = loadPlanName(option(args, 'plan'));
    const commit = requireCleanTree();
    const target = loadTarget(manifest, process.env);
    await checkWorkerHealth(manifest, commit);
    showTarget('Hosted load test (this creates and deletes test accounts)', {
      environment: manifest.environment,
      database: manifest.supabase.projectRef,
      worker: manifest.cloudflare.workerUrl,
      plan,
      commit,
    });
    await confirmTarget(manifest.environment);
    await runLoadTest(target, plan, commit);
  },

  /** Lists only. Without a key it reads the local journal and contacts nothing. */
  async 'test:leftovers'(manifest) {
    const read = process.env.STAGING_SUPABASE_SECRET_KEY
      ? reader(stagingProject(manifest, process.env))
      : null;
    printLeftovers(await inspectLeftovers(manifest, read));
  },

  async 'test:cleanup'(manifest, args) {
    const project = stagingProject(manifest, process.env);
    const ids = option(args, 'id')?.split(',') ?? [];
    // The Worker states its own project, so the manifest is not the only proof of staging.
    await checkWorkerHealth(manifest, null);
    await cleanUp(manifest, project, ids);
  },
};

export async function main([name, ...args] = process.argv.slice(2)): Promise<void> {
  const command = Object.hasOwn(commands, name ?? '') ? commands[name] : undefined;
  if (!command) throw missing(`Choose a command: ${Object.keys(commands).join(', ')}`);
  selectEnvironment(args, ['staging']);
  const allowed = ['target', ...(OPTIONS[name] ?? [])];
  const extra = args.filter((arg) => !allowed.some((item) => arg.startsWith(`--${item}=`)));
  if (extra.length) throw new GuardError('mismatch', `Unsupported option: ${extra.join(' ')}`);
  await command(loadManifest(), args);
}

if (isEntrypoint(import.meta.url)) await runCommand(main);
