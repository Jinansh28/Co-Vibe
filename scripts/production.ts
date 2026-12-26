import { GuardError, isEntrypoint, missing, runCommand, selectEnvironment } from './lib/guard.ts';
import { loadProductionManifest } from './lib/manifest.ts';
import { releaseCommands } from './staging/release.ts';

/**
 * Production has the guards of staging and no command for tests, load or cleanup. Each command
 * that changes something is refused until a reviewed commit sets `changesApproved` in
 * `config/production.manifest.json`, and then still asks for the typed name.
 */
export async function main([name, ...args] = process.argv.slice(2)): Promise<void> {
  const command = Object.hasOwn(releaseCommands, name ?? '') ? releaseCommands[name] : undefined;
  if (!command) throw missing(`Choose a command: ${Object.keys(releaseCommands).join(', ')}`);
  selectEnvironment(args, ['production']);
  const extra = args.filter((arg) => !arg.startsWith('--target='));
  if (extra.length) throw new GuardError('mismatch', `Unsupported option: ${extra.join(' ')}`);
  await command(loadProductionManifest());
}

if (isEntrypoint(import.meta.url)) await runCommand(main);
