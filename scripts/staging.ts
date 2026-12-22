import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  confirmTarget,
  currentCommit,
  GuardError,
  isEntrypoint,
  missing,
  requireCleanTree,
  runCommand,
  selectEnvironment,
  showTarget,
} from './lib/guard.ts';
import { loadManifest, type StagingManifest } from './lib/manifest.ts';
import { migrateStaging } from './staging/database.ts';
import { loadRuntimeSettings, startRuntime } from './staging/runtime.ts';
import {
  checkDeployedWeb,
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

export const commands: Record<string, (manifest: StagingManifest) => Promise<void>> = {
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
    hostedSettings(manifest, process.env);
    await checkWorkerHealth(manifest, commit);
    await checkDeployedWeb(manifest, commit);
    showTarget('Hosted staging tests (these create and delete test accounts)', {
      environment: manifest.environment,
      database: manifest.supabase.projectRef,
      worker: manifest.cloudflare.workerUrl,
      web: manifest.web.origin,
      commit,
    });
    await confirmTarget(manifest.environment);
    runHostedTests(manifest, commit, process.env);
  },
};

async function main() {
  const [name, ...args] = process.argv.slice(2);
  const command = Object.hasOwn(commands, name ?? '') ? commands[name] : undefined;
  if (!command) throw missing(`Choose a command: ${Object.keys(commands).join(', ')}`);
  selectEnvironment(args, ['staging']);
  const extra = args.filter((arg) => !arg.startsWith('--target='));
  if (extra.length) throw new GuardError('mismatch', `Unsupported option: ${extra.join(' ')}`);
  await command(loadManifest());
}

if (isEntrypoint(import.meta.url)) await runCommand(main);
