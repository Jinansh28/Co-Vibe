import fs from 'node:fs';
import { createRequire } from 'node:module';
import net, { type AddressInfo, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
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
  /** Folder with the source of the Worker to start with. Without it, this repository. */
  source?: string;
  /** Added to each direction of every connection, like the way to a hosted Worker. */
  delayMs?: number;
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
  // Each request has its own connection. The engine closes an idle one after five seconds. While
  // Git blocks this process, `fetch` does not notice, and could send a request into the closed one.
  apiFetch: (url, init) =>
    fetch(url, { ...init, headers: { ...(init?.headers as object), Connection: 'close' } }),
  secretKey: FAKE_SECRET_KEY,
  publishableKey: FAKE_PUBLISHABLE_KEY,
  identities: { prefix: 'covibe-staging-', domain: 'example.invalid' },
  journalDir: path.join(dir, 'journal'),
});

/** Passes everything on later, in the same order and without slowing down what follows. */
const late = (ms: number) => {
  const stream: Transform = new Transform({
    transform(chunk, _encoding, done) {
      setTimeout(() => stream.destroyed || stream.push(chunk), ms);
      done();
    },
    flush: (done) => void setTimeout(done, ms),
  });
  return stream;
};

/**
 * Keeps one address for the whole test and passes each connection on to the current engine. An
 * engine that is started again on its old port can find it taken, because the port was free for
 * a moment. Windows reports that as error 10013.
 */
async function startFrontDoor(delayMs: number) {
  const options = { allowHalfOpen: true, noDelay: true };
  const sockets = new Set<Socket>();
  let enginePort: number | undefined;
  const link = (from: Socket, to: Socket) => {
    sockets.add(from);
    if (delayMs) from.pipe(late(delayMs)).pipe(to);
    else from.pipe(to);
    from.on('error', () => to.destroy());
    from.on('close', () => sockets.delete(from));
  };
  const server = net.createServer(options, (client) => {
    if (!enginePort) return void client.destroy();
    const engine = net.connect({ ...options, host: '127.0.0.1', port: enginePort });
    link(client, engine);
    link(engine, client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    open(port: number) {
      enginePort = port;
    },
    /** Ends every connection, as the end of the engine does, and accepts no new one. */
    shut() {
      enginePort = undefined;
      for (const socket of sockets) socket.destroy();
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * Runs the real Worker in the local Workers engine with a fake Supabase. The engine is started
 * directly. `wrangler dev` would also load `.dev.vars`, which names the development project.
 */
export async function startLocalWorker({
  storage = 'sqlite',
  valueLimit,
  secondInstance = false,
  source = rootDir,
  delayMs = 0,
}: LocalOptions = {}) {
  const apiRequire = createRequire(path.join(rootDir, 'apps/api/package.json'));
  const wranglerRequire = createRequire(apiRequire.resolve('wrangler/package.json'));
  const { build } = wranglerRequire('esbuild');
  const { Miniflare } = wranglerRequire('miniflare');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-acceptance-'));
  const supabase = await startFakeSupabase();
  const bundleOf = async (root: string): Promise<string> => {
    const shared = ['protocol', 'shared', 'security'];
    const result = await build({
      entryPoints: [path.join(root, 'tests/acceptance/local/workerEntry.ts')],
      // Another version brings its own packages. Only what it installs comes from this repository.
      ...(root !== rootDir && {
        alias: Object.fromEntries(
          shared.map((name) => [
            `@co-vibe/${name}`,
            path.join(root, `packages/${name}/src/index.ts`),
          ])
        ),
        nodePaths: ['apps/api', ...shared.map((name) => `packages/${name}`)].map((folder) =>
          path.join(rootDir, folder, 'node_modules')
        ),
      }),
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
    return result.outputFiles[0].text;
  };
  let code = await bundleOf(source);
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
      modules: { 'worker.mjs': { type: 'esm', contents: code } },
    },
    env: {
      WORKSPACE_ROOM: { type: 'durable-object', worker: MAIN, exportName: 'WorkspaceRoom' },
      ...Object.fromEntries(
        Object.entries(settings).map(([name, value]) => [name, { type: 'text', value }])
      ),
    },
  });
  const createEngine = (port: number) =>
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
  const door = await startFrontDoor(delayMs);
  /**
   * The front door knows the port before the engine is ready, so connections are refused until the
   * engine listens and pass from then on, as without the door. No test sees this port, so another
   * one will do if it was taken.
   */
  const start = async () => {
    for (let attempt = 1; ; attempt++) {
      const port = await freePort();
      const started = createEngine(port);
      door.open(port);
      try {
        await started.ready;
        return started;
      } catch (error) {
        await started.dispose().catch(() => {});
        if (attempt === 3) throw error;
      }
    }
  };
  let engine = await start();
  const target = {
    ...localTarget(supabase.url, door.url, dir),
    ownership: supabase.ownership,
  };

  return {
    target,
    supabase,
    /**
     * Ends the process that holds every room and connection. Only what was saved survives. The
     * address stays the same, as it does when a Worker is deployed again. The outage lasts at
     * least `outageMs`. With `version`, the source in that folder runs from then on.
     */
    async restart(outageMs = 0, version?: string) {
      if (version) code = await bundleOf(version);
      await engine.dispose();
      door.shut();
      await new Promise((resolve) => setTimeout(resolve, outageMs));
      engine = await start();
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
      door.shut();
      await door.stop();
      await supabase.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type LocalWorker = Awaited<ReturnType<typeof startLocalWorker>>;
