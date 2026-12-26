import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { currentCommit, requireCleanTree, settingName, showTarget } from '../lib/guard.ts';
import { confirmChange, type Manifest } from '../lib/manifest.ts';
import { migrateHosted } from './database.ts';
import { loadRuntimeSettings, startRuntime } from './runtime.ts';
import { checkDeployedWeb, checkWorkerHealth } from './tests.ts';
import {
  buildWeb,
  checkBuildRecord,
  distDir,
  filesChecksum,
  readBuildRecord,
  scanBuild,
} from './web.ts';
import {
  checkSecretsFile,
  checkWranglerConfig,
  readWranglerConfig,
  runWrangler,
  verifyAccount,
  workerConfig,
  wranglerRunner,
} from './wrangler.ts';

const config = (manifest: Manifest) => ['--config', workerConfig(manifest)];

const workerTarget = (manifest: Manifest, commit: string) => ({
  environment: manifest.environment,
  account: manifest.cloudflare.accountId,
  worker: manifest.cloudflare.workerName,
  address: manifest.cloudflare.workerUrl,
  database: manifest.supabase.projectRef,
  storage: `sqlite, ${manifest.cloudflare.migrationTags.join(', ')}`,
  commit,
});

/** Bundles the Worker and compares its configuration. It uploads nothing. */
async function planWorker(manifest: Manifest, commit: string) {
  checkWranglerConfig(await readWranglerConfig(workerConfig(manifest)), manifest);
  const run = wranglerRunner(manifest);
  verifyAccount(run, manifest);
  showTarget('Worker', workerTarget(manifest, commit));
  const outdir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-worker-'));
  try {
    runWrangler(
      run,
      ['deploy', '--dry-run', '--outdir', outdir, ...config(manifest)],
      'The dry run'
    );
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

/** Used by staging and production. Everything they rely on comes from the reviewed manifest. */
export const releaseCommands: Record<string, (manifest: Manifest) => Promise<void>> = {
  async check(manifest) {
    checkWranglerConfig(await readWranglerConfig(workerConfig(manifest)), manifest);
    showTarget('The configuration is complete and consistent', {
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
    const secrets = process.env[settingName(manifest.environment, 'SECRETS_FILE')];
    const secretsFile = secrets ? checkSecretsFile(secrets) : undefined;
    const run = await planWorker(manifest, commit);
    console.log('A deployment that adds a storage migration cannot be rolled back past it.');
    await confirmChange(manifest, manifest.cloudflare.workerName);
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
        ...config(manifest),
      ],
      'The Worker deployment'
    );
    await waitForDeployment(() => checkWorkerHealth(manifest, commit));
    console.log('The Worker is healthy and runs this commit');
  },

  async 'web:build'(manifest) {
    const commit = requireCleanTree();
    showTarget('Web build', {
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
    checkBuildRecord(readBuildRecord(manifest), manifest, commit, filesChecksum(distDir(manifest)));
    scanBuild(distDir(manifest), manifest);
    const run = wranglerRunner(manifest);
    verifyAccount(run, manifest);
    showTarget('Web deployment', {
      environment: manifest.environment,
      account: manifest.cloudflare.accountId,
      project: manifest.cloudflare.pagesProject,
      address: manifest.web.origin,
      commit,
    });
    await confirmChange(manifest, manifest.cloudflare.pagesProject);
    runWrangler(
      run,
      [
        'pages',
        'deploy',
        distDir(manifest),
        `--project-name=${manifest.cloudflare.pagesProject}`,
        `--branch=${manifest.cloudflare.pagesBranch}`,
        `--commit-hash=${commit}`,
      ],
      'The web deployment'
    );
    await waitForDeployment(() => checkDeployedWeb(manifest, commit));
    console.log('The site serves this build');
  },

  'db:plan': (manifest) => migrateHosted(manifest, 'plan'),
  'db:migrate': (manifest) => {
    requireCleanTree();
    return migrateHosted(manifest, 'migrate');
  },

  async runtime(manifest) {
    const settings = loadRuntimeSettings(manifest);
    await checkWorkerHealth(manifest, null);
    showTarget('Runtime', {
      environment: manifest.environment,
      worker: manifest.cloudflare.workerUrl,
      address: manifest.runtime.endpoint,
      workspaces: settings.BASE_WORKSPACE_ROOT,
    });
    await startRuntime(settings);
  },
};
