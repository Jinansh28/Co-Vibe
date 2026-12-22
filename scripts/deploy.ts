import { isEntrypoint, mismatch, runCommand, selectEnvironment } from './lib/guard.ts';

/**
 * This command used to deploy the production-named Worker without asking. It now refuses every
 * target, because production has no reviewed manifest and staging has its own command.
 */
export function refuseDeployment(args: string[], stagingCommand: string): never {
  selectEnvironment(args, ['staging']);
  throw mismatch(`Use ${stagingCommand}, which checks the staging target first`);
}

if (isEntrypoint(import.meta.url)) {
  await runCommand(async () =>
    refuseDeployment(process.argv.slice(2), 'pnpm staging:worker:deploy')
  );
}
