import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { rootDir } from '../../../scripts/lib/guard.ts';
import type { AcceptanceTarget } from '../fixture.ts';
import {
  FAKE_JWT_SECRET,
  FAKE_PUBLISHABLE_KEY,
  FAKE_SECRET_KEY,
  startFakeSupabase,
} from './fakeSupabase.ts';

export type Storage = 'sqlite' | 'key-value';
export interface LocalOptions {
  storage?: Storage;
  /** Largest value the room may save, in bytes. */
  valueLimit?: number;
  /** Also runs a second Worker instance. It shares the rooms, and nothing in memory. */
  secondInstance?: boolean;
}
const MAIN = 'local-acceptance';
const SECOND = 'local-second-instance';

const workerBindings = (supabaseUrl: string) => ({
  ENVIRONMENT: 'test',
  SUPABASE_URL: supabaseUrl,
  SUPABASE_SERVICE_ROLE_KEY: FAKE_SECRET_KEY,
  SUPABASE_JWT_SECRET: FAKE_JWT_SECRET,
  RUNTIME_JWT_SECRET: 'local-fixture-runtime-secret-0123456789',
  ALLOWED_ORIGINS: 'https://app.test',
});

const localTarget = (supabase: string, api: string, dir: string): AcceptanceTarget => ({
  evidence: 'SIMULATED',
  projectRef: 'localfixturelocalfix',
  supabase,
  api,
  secretKey: FAKE_SECRET_KEY,
  publishableKey: FAKE_PUBLISHABLE_KEY,
  identities: { prefix: 'covibe-staging-', domain: 'example.invalid' },
  journalDir: path.join(dir, 'journal'),
});

/**
 * Runs the real Worker in the local Workers engine with a fake Supabase. The engine is started
 * directly. `wrangler dev` would also load `.dev.vars`, which names the development project.
 */
export async function startLocalWorker({
  storage = 'sqlite',
  valueLimit,
  secondInstance = false,
}: LocalOptions = {}) {
  const apiRequire = createRequire(path.join(rootDir, 'apps/api/package.json'));
  const wranglerRequire = createRequire(apiRequire.resolve('wrangler/package.json'));
  const { build } = wranglerRequire('esbuild');
  const { Miniflare } = wranglerRequire('miniflare');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-acceptance-'));
  const supabase = await startFakeSupabase();
  const bundle = await build({
    entryPoints: [path.join(rootDir, 'tests/acceptance/local/workerEntry.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'import'],
    target: 'es2022',
    external: ['node:*', 'cloudflare:*'],
    write: false,
    logLevel: 'error',
  });
  const settings: Record<string, string> = {
    ...workerBindings(supabase.url),
    ...(valueLimit ? { SIMULATED_VALUE_LIMIT: String(valueLimit) } : {}),
  };
  const instance = (name: string) => ({
    type: 'worker',
    name,
    compatibilityDate: '2024-11-06',
    compatibilityFlags: ['nodejs_compat'],
    manifest: {
      mainModule: 'worker.mjs',
      modulesRoot: dir,
      modules: { 'worker.mjs': { type: 'esm', contents: bundle.outputFiles[0].text } },
    },
    env: {
      WORKSPACE_ROOM: { type: 'durable-object', worker: MAIN, exportName: 'WorkspaceRoom' },
      ...Object.fromEntries(
        Object.entries(settings).map(([name, value]) => [name, { type: 'text', value }])
      ),
    },
  });
  const start = (port = 0) =>
    new Miniflare({
      host: '127.0.0.1',
      port,
      cf: false,
      resourcePersistencePath: path.join(dir, 'rooms'),
      workers: [
        {
          config: {
            ...instance(MAIN),
            exports: {
              WorkspaceRoom: {
                type: 'durable-object',
                storage: storage === 'sqlite' ? 'sqlite' : 'legacy-kv',
              },
            },
          },
        },
        ...(secondInstance ? [{ config: instance(SECOND) }] : []),
      ],
    });
  let engine = start();
  const target = localTarget(supabase.url, (await engine.ready).origin, dir);

  return {
    target,
    supabase,
    /**
     * Ends the process that holds every room and connection. Only what was saved survives. The
     * address stays the same, as it does when a Worker is deployed again.
     */
    async restart() {
      const { port } = new URL(target.api);
      await engine.dispose();
      engine = start(Number(port));
      target.api = (await engine.ready).origin;
    },
    /** Sends a request through the second instance. */
    async second(path: string, init: RequestInit = {}): Promise<Response> {
      return (await engine.getWorker(SECOND)).fetch(target.api + path, init);
    },
    /** Calls one object directly, for the simulated faults in `workerEntry.ts`. */
    async object(name: string, path: string): Promise<Response> {
      const namespace = await engine.getDurableObjectNamespace('WORKSPACE_ROOM', MAIN);
      return namespace.get(namespace.idFromName(name)).fetch('https://simulate' + path);
    },
    async stop() {
      await engine.dispose();
      await supabase.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type LocalWorker = Awaited<ReturnType<typeof startLocalWorker>>;
