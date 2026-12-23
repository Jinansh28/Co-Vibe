import { createClient } from '@supabase/supabase-js';
import type { HealthCheckResponse } from '@co-vibe/protocol';
import { isDevOrTestEnvironment, resolveJwtSecret, type Env } from '../middleware/auth.js';
import { databaseSettings, isTableMissingError } from './database.js';

type Bindings = Env['Bindings'];
type Checks = NonNullable<HealthCheckResponse['checks']>;

/** One column list per table, including the columns that later migrations added. */
const REQUIRED_TABLES: Record<string, string> = {
  users: 'id,auth_user_id',
  projects: 'id,join_code',
  project_members: 'id,role',
  workspaces: 'id,active_branch',
  repositories: 'id',
  collaboration_sessions: 'id',
  agents: 'id',
  agent_tasks: 'id,workspace_id',
  agent_runs: 'id,task_id,started_by,cancel_requested_at',
  tool_calls: 'id,run_id',
  change_sets: 'id,base_revision,decided_by',
  agent_operations: 'id,digest,claim_id',
  ai_conversations: 'id,task_id',
  audit_logs: 'id',
  github_oauth_tokens: 'id,user_id',
};

const CHECK_TIMEOUT_MS = 5_000;
const HEALTHY_TTL_MS = 60_000;
const UNHEALTHY_TTL_MS = 10_000;

/**
 * Settings that must be right before the Worker serves anything outside development and tests.
 * The names are for the server log. The public health response never contains them.
 */
export function configurationProblems(env?: Bindings): string[] {
  if (isDevOrTestEnvironment(env)) return [];
  const problems: string[] = [];
  const environment = env?.ENVIRONMENT?.trim();
  if (environment !== 'staging' && environment !== 'production') problems.push('ENVIRONMENT');

  const settings = databaseSettings(env);
  let host: string | undefined;
  try {
    const url = new URL(settings?.url ?? '');
    if (url.protocol === 'https:') host = url.hostname;
  } catch {
    host = undefined;
  }
  if (!host) problems.push('SUPABASE_URL');
  if (!settings) problems.push('SUPABASE_SERVICE_ROLE_KEY');

  // Staging must say which project it expects. Production is checked once it sets this value.
  const reference = env?.EXPECTED_SUPABASE_REF?.trim();
  if (reference ? host !== `${reference}.supabase.co` : environment === 'staging') {
    problems.push('EXPECTED_SUPABASE_REF');
  }
  if (!resolveJwtSecret('supabase', env).ok) problems.push('SUPABASE_JWT_SECRET');
  if (!resolveJwtSecret('runtime', env).ok) problems.push('RUNTIME_JWT_SECRET');
  if (environment === 'staging' && !env?.ALLOWED_ORIGINS?.trim()) problems.push('ALLOWED_ORIGINS');
  return problems;
}

/** Reads no rows. A missing table, column or grant is a failure, not an outage. */
async function probeDatabase(env?: Bindings): Promise<Checks['database']> {
  const settings = databaseSettings(env);
  if (!settings) return 'failed';
  const client = createClient(settings.url, settings.key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
  const results = await Promise.all(
    Object.entries(REQUIRED_TABLES).map(async ([table, columns]) => {
      const { error } = await client
        .from(table)
        .select(columns)
        .limit(0)
        .retry(false)
        .abortSignal(signal);
      if (!error) return 'ok' as const;
      console.error('[health] Required table check failed', { table, code: error.code });
      // 42703: column does not exist. 42P01: table does not exist. 42501: permission denied.
      const wrongSchema =
        isTableMissingError(error) || ['42703', '42P01', '42501'].includes(error.code);
      return wrongSchema ? ('failed' as const) : ('unavailable' as const);
    })
  );
  if (results.includes('failed')) return 'failed';
  return results.includes('unavailable') ? 'unavailable' : 'ok';
}

let cached: { key: string; expiresAt: number; result: Checks['database'] } | null = null;

/**
 * The health route is public, so a finished result is reused for a short time to limit database
 * load. A check in progress is not shared: a Worker request cannot safely wait for another
 * request's network call.
 */
async function checkDatabase(env?: Bindings): Promise<Checks['database']> {
  const settings = databaseSettings(env);
  const key = `${settings?.url}::${settings?.key}`;
  if (cached?.key === key && cached.expiresAt > Date.now()) return cached.result;
  let result: Checks['database'];
  try {
    result = await probeDatabase(env);
  } catch {
    result = 'unavailable';
  }
  const ttl = result === 'ok' ? HEALTHY_TTL_MS : UNHEALTHY_TTL_MS;
  cached = { key, expiresAt: Date.now() + ttl, result };
  return result;
}

export function resetEnvironmentCheck(): void {
  cached = null;
}

/** `ok` outside development means that the real database answered with the expected schema. */
export async function checkHealth(
  env?: Bindings
): Promise<Pick<HealthCheckResponse, 'status' | 'environment' | 'commit' | 'checks'>> {
  const identity = {
    ...(env?.ENVIRONMENT ? { environment: env.ENVIRONMENT.trim() } : {}),
    ...(env?.DEPLOY_COMMIT ? { commit: env.DEPLOY_COMMIT } : {}),
  };
  if (isDevOrTestEnvironment(env)) {
    return {
      ...identity,
      status: 'ok',
      checks: { configuration: 'not_checked', database: 'not_checked' },
    };
  }
  const problems = configurationProblems(env);
  if (problems.length) {
    console.error('[health] Invalid Worker configuration', { settings: problems });
    return {
      ...identity,
      status: 'down',
      checks: { configuration: 'failed', database: 'not_checked' },
    };
  }
  const database = await checkDatabase(env);
  return {
    ...identity,
    status: database === 'ok' ? 'ok' : database === 'failed' ? 'down' : 'degraded',
    checks: { configuration: 'ok', database },
  };
}
