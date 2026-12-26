import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Exit codes, so a caller can tell a missing setting from a wrong target. */
export const EXIT = { failed: 1, missing: 2, mismatch: 3, unconfirmed: 4 } as const;

export class GuardError extends Error {
  public readonly exitCode: number;

  constructor(kind: keyof typeof EXIT, message: string) {
    super(message);
    this.name = 'GuardError';
    this.exitCode = EXIT[kind];
  }
}

export const missing = (message: string) => new GuardError('missing', message);
export const mismatch = (message: string) => new GuardError('mismatch', message);

export type Environment = 'local' | 'development' | 'staging' | 'production';
type Vars = Record<string, string | undefined>;

export function option(args: string[], name: string): string | undefined {
  const matches = args.filter((arg) => arg.startsWith(`--${name}=`));
  if (matches.length > 1) throw mismatch(`--${name} was given more than once`);
  return matches[0]?.slice(name.length + 3) || undefined;
}

/** There is no default environment. A missing or unsupported choice stops the command. */
export function selectEnvironment(args: string[], allowed: Environment[]): Environment {
  const target = option(args, 'target');
  if (!target) throw missing(`Choose the environment with --target=<${allowed.join('|')}>`);
  if (target === 'production' && !allowed.includes('production')) {
    throw mismatch('Production is refused here. Only the production commands may name it');
  }
  if (!allowed.includes(target as Environment)) {
    throw mismatch(`This command does not support --target=${target}`);
  }
  return target as Environment;
}

/** Each environment has its own names, so a value of one is never read for another. */
export const settingName = (environment: Environment, name: string) =>
  `${environment.toUpperCase()}_${name}`;

export function requireVar(env: Vars, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw missing(`Missing ${name}`);
  return value;
}

/** An optional variable may only repeat the approved value. It can never override it. */
export function refuseOverride(env: Vars, name: string, expected: string): void {
  const value = env[name]?.trim();
  if (value && value !== expected) throw mismatch(`${name} does not match the approved target`);
}

/** Removes secret values and anything shaped like a credential or address before output. */
export function redact(text: string, secrets: Array<string | undefined> = []): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) result = result.replaceAll(secret, '[redacted]');
  }
  return result
    .replace(/\bpostgres(?:ql)?:\/\/\S+/gi, '[redacted-url]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[redacted-token]')
    .replace(/\bsb_(?:secret|publishable)_[\w-]+/g, '[redacted-key]')
    .replace(/\bBearer\s+[\w.~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/([?&](?:token|apikey|access_token|refresh_token)=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[redacted-email]');
}

const SYSTEM_VARS = new Set(
  [
    'PATH PATHEXT HOME USERPROFILE HOMEDRIVE HOMEPATH SYSTEMROOT SYSTEMDRIVE WINDIR COMSPEC',
    'APPDATA LOCALAPPDATA PROGRAMDATA PROGRAMFILES TEMP TMP TMPDIR LANG LC_ALL TERM TZ',
    'DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG XDG_CONFIG_HOME XDG_CACHE_HOME XDG_RUNTIME_DIR',
    'CI GITHUB_ACTIONS PLAYWRIGHT_BROWSERS_PATH NODE_EXTRA_CA_CERTS HTTP_PROXY HTTPS_PROXY NO_PROXY',
  ]
    .join(' ')
    .split(' ')
);

/** Child processes get system variables and explicit values only, never the caller's settings. */
export function childEnv(extra: Record<string, string>, source: Vars = process.env) {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && SYSTEM_VARS.has(name.toUpperCase())) env[name] = value;
  }
  return { ...env, ...extra };
}

export const sha256 = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');

export function git(args: string[], cwd = rootDir): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw missing('Git could not read the current commit');
  return result.stdout.trim();
}

export function currentCommit(): string {
  return git(['rev-parse', 'HEAD']);
}

/** A remote change must come from a commit that can be found again. */
export function requireCleanTree(): string {
  if (git(['status', '--porcelain'])) {
    throw mismatch('The working tree has uncommitted changes. Commit or remove them first');
  }
  return currentCommit();
}

export function showTarget(title: string, target: Record<string, string>): void {
  const width = Math.max(...Object.keys(target).map((key) => key.length));
  console.log(title);
  for (const [key, value] of Object.entries(target)) {
    console.log(`  ${key.padEnd(width)}  ${value}`);
  }
}

export interface ConfirmDeps {
  env?: Vars;
  isTTY?: boolean;
  ask?: (question: string) => Promise<string>;
}

/** The operator types the target name. In GitHub Actions the typed name is a workflow input. */
export async function confirmTarget(expected: string, deps: ConfirmDeps = {}): Promise<void> {
  const env = deps.env ?? process.env;
  let answer: string | undefined;
  if (env.GITHUB_ACTIONS === 'true') {
    answer = env.CONFIRM;
  } else if (deps.isTTY ?? process.stdin.isTTY) {
    const question = `Type ${expected} to continue: `;
    if (deps.ask) {
      answer = await deps.ask(question);
    } else {
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      try {
        answer = await prompt.question(question);
      } finally {
        prompt.close();
      }
    }
  }
  if (answer?.trim() !== expected) {
    throw new GuardError(
      'unconfirmed',
      `Not confirmed. Nothing was changed (expected ${expected})`
    );
  }
}

/** Reports the reason without a stack trace, which could contain a connection string. */
export async function runCommand(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Stopped: ${redact(message)}`);
    process.exitCode = err instanceof GuardError ? err.exitCode : EXIT.failed;
  }
}

export function isEntrypoint(moduleUrl: string): boolean {
  return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(moduleUrl);
}
