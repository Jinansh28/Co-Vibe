import { isEntrypoint, runCommand } from './lib/guard.ts';
import { refuseDeployment } from './deploy.ts';

if (isEntrypoint(import.meta.url)) {
  await runCommand(async () => refuseDeployment(process.argv.slice(2), 'pnpm staging:web:deploy'));
}
