import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A stand-in for the Docker service, reached through `DOCKER_HOST`. It isolates nothing and runs
 * nothing, so it proves only what the runtime asks Docker for, and when. `operationSandbox.test.ts`
 * checks the real isolation.
 */
export async function startFakeDocker(
  execute: (command: string[]) => { stdout?: string; exitCode?: number } = () => ({})
) {
  const containers = new Map<string, { name: string; config: Record<string, any> }>();
  const execs = new Map<string, { container: string; command: string[]; exitCode?: number }>();
  /** Commands of the agent, without what the runtime does to prepare a sandbox. */
  const commands: string[][] = [];
  let held = Promise.resolve();
  const image = `sha256:${'a'.repeat(64)}`;

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString();
    const body = text ? JSON.parse(text) : {};
    const { pathname, searchParams } = new URL(req.url!, 'http://docker');
    const reply = (status: number, answer?: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(answer === undefined ? undefined : JSON.stringify(answer));
    };
    const [kind, id, action] = pathname.split('/').slice(1).map(decodeURIComponent);
    if (kind === 'images') return reply(200, { Id: image });
    if (kind === 'exec') {
      const exec = execs.get(id)!;
      if (action === 'json') return reply(200, { ExitCode: exec.exitCode ?? null, Running: false });
      const shell = exec.command.join(' ');
      const real = commandsOf(exec.command);
      const internal = /^(cp|rm) /.test(shell) || shell.includes('kill -');
      res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
      res.flushHeaders();
      if (!internal) {
        commands.push(real);
        await held;
      }
      if (!containers.has(exec.container)) return res.destroy();
      const { stdout = '', exitCode = 0 } = internal ? {} : execute(real);
      exec.exitCode = exitCode;
      const frame = Buffer.alloc(8);
      frame[0] = 1;
      frame.writeUInt32BE(Buffer.byteLength(stdout), 4);
      return res.end(Buffer.concat([frame, Buffer.from(stdout)]));
    }
    if (id === 'create') {
      const created = randomBytes(32).toString('hex');
      containers.set(created, { name: searchParams.get('name')!, config: body });
      return reply(201, { Id: created, Warnings: [] });
    }
    if (id === 'json') {
      const wanted: string[] = JSON.parse(searchParams.get('filters') ?? '{}').name ?? [''];
      const found = [...containers].filter(([, { name }]) =>
        wanted.some((part) => `/${name}`.includes(part.replace(/^\^/, '')))
      );
      return reply(
        200,
        found.map(([Id, { name }]) => ({ Id, Names: [`/${name}`] }))
      );
    }
    const container = containers.get(id);
    if (!container) return reply(404, { message: 'No such container' });
    if (req.method === 'DELETE') {
      containers.delete(id);
      return reply(204);
    }
    if (action === 'exec') {
      const created = randomBytes(32).toString('hex');
      execs.set(created, { container: id, command: body.Cmd });
      return reply(201, { Id: created });
    }
    if (action === 'json') {
      const { HostConfig, ...Config } = container.config;
      const Mounts = (HostConfig.Binds ?? []).map((bind: string) => {
        const [, Source, Destination, mode] = bind.match(/^(.*):(\/[^:]*):(\w+)$/)!;
        return { Type: 'bind', Source, Destination, RW: mode !== 'ro' };
      });
      return reply(200, { Id: id, Image: Config.Image, Config, HostConfig, Mounts });
    }
    return reply(204);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    host: `tcp://127.0.0.1:${(server.address() as AddressInfo).port}`,
    image,
    commands,
    containers,
    reset() {
      commands.length = 0;
      containers.clear();
      held = Promise.resolve();
    },
    /** Keeps every later command running until the returned function is called. */
    hold() {
      let release!: () => void;
      held = new Promise((resolve) => (release = resolve));
      return release;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** The runtime wraps a command in a shell that first writes its process ID to a file. */
function commandsOf(command: string[]): string[] {
  const marker = command.indexOf('--');
  return command[0]?.endsWith('sh') && marker > 0 ? command.slice(marker + 2) : command;
}
