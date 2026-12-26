import { mismatch, missing, requireVar } from '../../scripts/lib/guard.ts';
import { loadManifest, type StagingManifest } from '../../scripts/lib/manifest.ts';
import { hostedSettings } from '../../scripts/staging/tests.ts';

type Vars = Record<string, string | undefined>;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function requireStaging(env: Vars, manifest: StagingManifest): void {
  if (requireVar(env, 'COVIBE_HOSTED_TARGET') !== manifest.environment) {
    throw mismatch('COVIBE_HOSTED_TARGET must be staging. Start hosted tests with staging:test');
  }
  if (requireVar(env, 'E2E_BASE_URL') !== manifest.web.origin) {
    throw mismatch('E2E_BASE_URL is not the staging site in the manifest');
  }
}

/** Hosted tests are skipped only if nobody asked for them. Half of the settings is an error. */
export function hostedRequested(env: Vars = process.env): boolean {
  if (env.COVIBE_HOSTED_RELEASE === '1') return true;
  if (env.COVIBE_HOSTED_RELEASE || env.COVIBE_HOSTED_TARGET) {
    throw missing('The hosted tests are only partly set up. Start them with staging:test');
  }
  return false;
}

/** Browser tests open this computer, or the staging site in the manifest. Nothing else. */
export function resolveBaseURL(
  env: Vars = process.env,
  load: () => StagingManifest = loadManifest
): string {
  const value = env.E2E_BASE_URL?.trim() || 'http://localhost:5173';
  if (URL.canParse(value) && LOOPBACK.has(new URL(value).hostname)) return value;
  requireStaging(env, load());
  return value;
}

/** Hosted tests take every address from the manifest and only the keys from the environment. */
export function hostedTarget(env: Vars = process.env, load: () => StagingManifest = loadManifest) {
  const manifest = load();
  requireStaging(env, manifest);
  const settings = hostedSettings(manifest, env);
  return {
    evidence: 'HOSTED' as const,
    projectRef: manifest.supabase.projectRef,
    storage: manifest.cloudflare.durableObjects[0].storage,
    supabase: manifest.supabase.url,
    secretKey: settings.STAGING_SUPABASE_SECRET_KEY,
    publishableKey: settings.STAGING_SUPABASE_PUBLISHABLE_KEY,
    geminiKey: settings.STAGING_GEMINI_API_KEY,
    api: manifest.cloudflare.workerUrl,
    web: manifest.web.origin,
    sandboxImage: settings.SANDBOX_DOCKER_IMAGE,
    runtime: new URL(manifest.runtime.endpoint),
    identities: manifest.testIdentities,
  };
}
