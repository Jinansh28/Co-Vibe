import { execFileSync, fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { childEnv, rootDir } from '../../scripts/lib/guard.ts';
import { pause, type Fixture, type Identity } from './fixture.ts';

/**
 * A scripted stand-in for a local model. It reads one file and proposes the same text with
 * " - edited" added, so a proposal shows whose computer the tools ran on. For a prompt such as
 * `Run ["node","a.js"]`, it asks for this command instead. `Edit a.txt to "b"` sets the exact text.
 * With `(broken first)`, its first tool call has arguments that cannot be read.
 */
export async function startScriptedModel() {
  const requests: string[] = [];
  /** What the tools answered. */
  const answers: string[] = [];
  /** The whole last request. */
  let last = '';
  let held = Promise.resolve();
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    last = Buffer.concat(chunks).toString();
    const { messages } = JSON.parse(last) as {
      messages: Array<{
        role: string;
        content: string;
        tool_calls?: Array<{ function: { arguments: unknown } }>;
      }>;
    };
    // As Ollama does.
    const calls = messages.flatMap(({ tool_calls }) => tool_calls ?? []);
    if (calls.some((call) => typeof call.function.arguments !== 'object')) {
      res.statusCode = 400;
      return void res.end(JSON.stringify({ error: 'arguments must be an object' }));
    }
    const prompt = messages.find(({ role }) => role === 'user')!.content;
    const file = prompt.match(/Edit (\S+)/)?.[1];
    const text = prompt.match(/Edit \S+ to "([^"]+)"/)?.[1];
    const [command, ...args] = JSON.parse(prompt.match(/Run (\[.+\])/)?.[1] ?? '[]') as string[];
    const all = messages.filter(({ role }) => role === 'tool').map(({ content }) => content);
    const results = all.filter((content) => !content.startsWith('Error: Invalid JSON'));
    const broken = prompt.includes('(broken first)') && !all.length;
    requests.push(prompt);
    if (results.length) answers.push(results.at(-1)!);
    await held;
    const call = (name: string, args: unknown) => ({
      role: 'assistant',
      content: '',
      tool_calls: [{ function: { name, arguments: args } }],
    });
    const message = broken
      ? call('read_file', '{"path": ')
      : !results.length
        ? command
          ? call('run_command', { command, args })
          : call('read_file', { path: file })
        : results.length === 1 && file
          ? call('write_file', {
              path: file,
              content: `${text ?? `${results[0].trimEnd()} - edited`}\n`,
            })
          : { role: 'assistant', content: 'Done.' };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ message, done_reason: 'stop' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    answers,
    get last() {
      return last;
    },
    /** Keeps every later answer back until the returned function is called. */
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

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const TEMP_PREFIX = 'covibe-acceptance-';
export const makeTempDir = (name: string) =>
  fs.mkdtempSync(path.join(os.tmpdir(), `${TEMP_PREFIX}${name}-`));
export function removeTempDir(dir: string) {
  // Refuses anything that `makeTempDir` did not create.
  if (path.dirname(dir) !== path.resolve(os.tmpdir())) return;
  if (!path.basename(dir).startsWith(TEMP_PREFIX)) return;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** The commit that both computers cloned. */
export function createOrigin(): string {
  const dir = makeTempDir('origin');
  git(dir, 'init', '-b', 'main');
  git(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'shared.txt'), 'shared text\n');
  git(dir, 'add', '.');
  git(
    dir,
    ...['-c', 'user.name=Release fixture', '-c', 'user.email=release@example.invalid'],
    ...['commit', '-m', 'Release baseline']
  );
  return dir;
}

export interface Computer {
  /** This person's own copy of the project. */
  root: string;
  start(): Promise<Runtime>;
  remove(): void;
}

/** One person's clone, on a branch with their name. */
export function createComputer(
  fixture: Fixture,
  name: string,
  workspaceId: string,
  origin: string,
  modelUrl: string
): Computer {
  const base = makeTempDir(name);
  const root = path.join(base, '.workspaces', workspaceId);
  fs.mkdirSync(path.dirname(root), { recursive: true });
  git(base, 'clone', '--quiet', '-c', 'core.autocrlf=false', origin, root);
  git(root, 'config', 'user.name', name);
  git(root, 'config', 'user.email', `${name}@example.invalid`);
  git(root, 'checkout', '--quiet', '-b', `${name}-main`);
  return {
    root,
    start: () => startRuntime(fixture, base, modelUrl),
    remove: () => removeTempDir(base),
  };
}

export interface Runtime {
  identity: object;
  /** Address of this computer's local server. */
  url: string;
  /** Everything that this computer's terminal has shown. */
  terminal(): string;
  /** Types into this computer's terminal. */
  type(text: string): void;
  /** Calls this computer's local server with a grant that some runtime issued. */
  call(grant: string, workspaceId: string, path: string, body?: unknown): Promise<Response>;
  /** Asks the Worker for a pairing challenge. */
  challenge(actor: Identity, workspaceId: string): Promise<Challenge>;
  /** Types the code into this computer's terminal, and returns the local server's answer. */
  redeem(challenge: Challenge): Promise<{ status: number; token?: string }>;
  /** Pairs as the website and the person at the computer do together. Returns the local grant. */
  pair(actor: Identity, workspaceId: string): Promise<string>;
  stop(): Promise<void>;
}
interface Challenge {
  code: string;
  challengeId: string;
  workspaceId: string;
}

/** The reason that a runtime wrote to its terminal. It is a fixed word, never a secret. */
const pairingRefusal = (output: string) => /Pairing failed \((\w+)\)/.exec(output)?.[1];

async function startRuntime(fixture: Fixture, base: string, modelUrl: string): Promise<Runtime> {
  const runtimeRequire = createRequire(path.join(rootDir, 'apps/runtime/package.json'));
  const child = fork(fileURLToPath(new URL('./runtimeProcess.ts', import.meta.url)), {
    // Outside the repository, so the runtime cannot load a developer's .env file.
    cwd: base,
    execArgv: ['--import', pathToFileURL(runtimeRequire.resolve('tsx')).href],
    env: childEnv({
      NODE_ENV: 'test',
      BASE_WORKSPACE_ROOT: base,
      RUNTIME_SERVER_URL: fixture.api,
      OLLAMA_BASE_URL: modelUrl,
      TSX_TSCONFIG_PATH: path.join(rootDir, 'apps/runtime/tsconfig.json'),
      // Staging names the approved image by its digest. Without a value, the default one is used.
      ...(process.env.SANDBOX_DOCKER_IMAGE && {
        SANDBOX_DOCKER_IMAGE: process.env.SANDBOX_DOCKER_IMAGE,
      }),
    }),
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  child.stdout!.on('data', (data) => (output += data));
  child.stderr!.on('data', (data) => (output += data));
  const { port, identity } = await new Promise<{ port: number; identity: object }>(
    (resolve, reject) => {
      child.once('message', (message) => resolve(message as { port: number; identity: object }));
      child.once('error', reject);
      child.once('exit', () => reject(new Error(`The runtime did not start: ${output}`)));
    }
  );
  const local = `http://127.0.0.1:${port}`;
  const runtime: Runtime = {
    identity,
    url: local,
    terminal: () => output,
    type: (text) => void child.stdin!.write(`${text}\n`),
    call: (grant, workspaceId, route, body) =>
      fetch(local + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${grant}`,
          'X-Workspace-Id': workspaceId,
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      }),
    async challenge(actor, workspaceId) {
      const response = await fixture.post(
        actor,
        `/api/v1/workspaces/${workspaceId}/runtime/pairing`,
        identity
      );
      if (!response.ok) throw new Error(`Pairing challenge returned HTTP ${response.status}`);
      return (await response.json()) as Challenge;
    },
    async redeem({ code, challengeId, workspaceId }) {
      const answer = fetch(`${local}/api/v1/pairing/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeId, workspaceId }),
        signal: AbortSignal.timeout(60_000),
      });
      runtime.type(code);
      const response = await answer;
      const { token } = (await response.json().catch(() => ({}))) as { token?: string };
      return { status: response.status, token };
    },
    async pair(actor, workspaceId) {
      const earlier = output.length;
      const { status, token } = await runtime.redeem(await runtime.challenge(actor, workspaceId));
      if (status === 200 && token) return token;
      let reason: string | undefined;
      // The text of the terminal can arrive after the answer.
      for (let tries = 0; !(reason = pairingRefusal(output.slice(earlier))) && tries < 20; tries++)
        await pause(50);
      reason ??= 'no_reason_given';
      // Error text is not kept after a hosted run. This line is.
      fixture.report('PAIRING_FAILED', `HTTP ${status}, ${reason}`);
      throw new Error(`Pairing returned HTTP ${status}, ${reason}: ${output}`);
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode) return;
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGKILL');
      await exited;
    },
  };
  return runtime;
}

export interface Proposal {
  changeSetId: string;
  originalContent: string;
  modifiedContent: string;
  patch?: string;
  baseRevision?: string;
  changedFiles: string[];
}

/** Runs the agent on one computer, and returns the change that it proposes for review. */
export async function propose(
  runtime: Runtime,
  grant: string,
  workspaceId: string,
  file: string
): Promise<Proposal> {
  const response = await runtime.call(grant, workspaceId, '/api/v1/agent/run', {
    prompt: `Edit ${file} (${randomBytes(4).toString('hex')})`,
  });
  if (response.status !== 200) throw new Error(`The agent returned HTTP ${response.status}`);
  const events = (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const proposal = events.find(({ state }) => state === 'AWAITING_APPROVAL')?.diffData;
  if (!proposal) throw new Error(`The agent proposed nothing: ${JSON.stringify(events.at(-1))}`);
  return proposal;
}
