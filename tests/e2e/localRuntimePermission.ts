import type { BrowserContext } from '@playwright/test';
import { mismatch } from '../../scripts/lib/guard.ts';
import { loadManifest } from '../../scripts/lib/manifest.ts';

/**
 * Gives the staging site the permission that a tester gives in the browser's prompt, in this
 * context only. Every other site stays blocked, and no browser protection is turned off.
 */
export async function allowLocalRuntime(context: BrowserContext, origin: string): Promise<void> {
  // An empty origin would allow every site.
  if (origin !== loadManifest().web.origin) {
    throw mismatch('Only the staging site in the manifest may contact this computer');
  }
  await context.grantPermissions(['local-network-access'], { origin });
}
