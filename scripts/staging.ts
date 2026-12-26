import {
  confirmTarget,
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
import { loadPlanName, loadTarget, runLoadTest } from './staging/load.ts';
import { releaseCommands } from './staging/release.ts';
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

/** Options besides --target. Every other command refuses any option. */
const OPTIONS: Record<string, string[]> = { 'test:cleanup': ['id'], load: ['plan'] };

export const commands: Record<
  string,
  (manifest: StagingManifest, args: string[]) => Promise<void>
> = {
  ...releaseCommands,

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
