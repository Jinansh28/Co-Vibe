import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 100 * 1024 * 1024;

/**
 * Runs Git on the host for a project that a sandbox or a cloned repository may control.
 *
 * Git starts programs that the configuration of a repository names. So this module decides which
 * repository Git uses, and overrides every setting that names a program. Start Git on the host
 * only through this module.
 */

export interface HostGitOptions {
  /** The project folder, or the working copy of an agent run. */
  root: string;
  /** The project that owns `root`, when `root` is the working copy of an agent run. */
  mainRoot?: string;
  /**
   * Filters never run. `off` treats the stored and the checked-out content as equal. `refuse` makes
   * Git fail for a file that has a filter, so it never stores content that needed one.
   */
  filters?: 'off' | 'refuse';
}

export interface HostGitResult {
  stdout: string;
  stderr: string;
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const refuse = (reason: string) => new Error(`Git was not started: ${reason}`);

/** Windows prefers a program in the current folder, which is the project. So use the full path. */
async function findGit(root: string): Promise<string> {
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const folder of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue;
    const fromRoot = path.relative(root, folder);
    if (!fromRoot.startsWith('..') && !path.isAbsolute(fromRoot)) continue;
    const file = path.join(folder, name);
    const usable = await fs.access(file, constants.X_OK).then(
      () => true,
      () => false
    );
    if (usable && (await fs.stat(file)).isFile()) return file;
  }
  throw refuse('it is not installed, or not in PATH.');
}

/** The environment without the variables that would choose a repository, settings or programs. */
function baseEnv(): NodeJS.ProcessEnv {
  const kept = /^GIT_(AUTHOR_|COMMITTER_|SSL_|CONFIG_(GLOBAL|SYSTEM|NOSYSTEM)$)/i;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name) || kept.test(name))
  );
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    // A missing object must not start the transport program that the repository names.
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: 'none',
    NoDefaultCurrentDirectoryInExePath: '1',
  };
}

const checkedVersions = new Set<string>();

/** Older versions ignore the overrides below without an error. */
async function assertVersion(git: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (checkedVersions.has(git)) return;
  const { stdout } = await execFileAsync(git, ['--version'], { env });
  const [major, minor] = (stdout.match(/(\d+)\.(\d+)/)?.slice(1) ?? ['0', '0']).map(Number);
  if (major < 2 || (major === 2 && minor < 31)) throw refuse('version 2.31 or later is needed.');
  checkedVersions.add(git);
}

/** The folder with the metadata of a linked working copy, if that metadata names the copy. */
async function namesCopy(metadata: string, copy: string): Promise<boolean> {
  try {
    const pointer = (await fs.readFile(path.join(metadata, 'gitdir'), 'utf8')).trim();
    const owner = path.dirname(path.resolve(metadata, pointer));
    return (await fs.realpath(owner)) === (await fs.realpath(copy));
  } catch {
    return false;
  }
}

/** Refuses a `.git` that sends Git to a repository outside the project. */
async function repositoryOf(root: string): Promise<string> {
  const dotGit = path.join(root, '.git');
  const stat = await fs.lstat(dotGit).catch((error) => {
    throw isMissing(error) ? refuse('the project is not a Git repository.') : error;
  });
  /** Where `commondir` in this folder leads. Git takes the settings and commits from there. */
  const sharedBy = (folder: string) =>
    fs.readFile(path.join(folder, 'commondir'), 'utf8').then(
      (text) => path.resolve(folder, text.trim()),
      (error) => (isMissing(error) ? null : Promise.reject(error))
    );
  if (stat.isDirectory()) {
    if (!(await sharedBy(dotGit))) return dotGit;
  } else if (stat.isFile()) {
    const target = (await fs.readFile(dotGit, 'utf8')).match(/^gitdir: (.+?)\s*$/)?.[1];
    const metadata = target && path.resolve(root, target);
    if (metadata && (await namesCopy(metadata, root))) {
      const main = path.dirname(path.dirname(metadata));
      if ((await sharedBy(metadata)) === main && !(await sharedBy(main))) return main;
    }
  }
  throw refuse('the .git of the project leads to another repository.');
}

/** Finds the metadata of a run's copy in the project. The copy itself is not trusted. */
async function metadataOfCopy(mainRoot: string, copy: string): Promise<string> {
  const folder = path.join(await repositoryOf(mainRoot), 'worktrees');
  for (const name of await fs.readdir(folder).catch(() => []))
    if (await namesCopy(path.join(folder, name), copy)) return path.join(folder, name);
  throw refuse('the working copy does not belong to the project.');
}

const FIXED: Array<[string, string]> = [
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
  ['commit.gpgSign', 'false'],
  ['gc.auto', '0'],
  ['maintenance.auto', 'false'],
  ['safe.bareRepository', 'explicit'],
  // Git starts a second Git in a nested repository, and that one would follow its own settings.
  ['submodule.recurse', 'false'],
  ['diff.ignoreSubmodules', 'dirty'],
  ['status.submoduleSummary', 'false'],
];

/** Overrides the settings whose names the repository, or the user, can choose freely. */
function overridesFor(names: string[], filters: 'off' | 'refuse'): Array<[string, string]> {
  const overrides = new Map<string, string>();
  for (const name of names) {
    const [section, last] = [name.split('.')[0], name.slice(name.lastIndexOf('.') + 1)];
    const id = name.slice(section.length + 1, -last.length - 1);
    if (!id) continue;
    const prefix = `${section}.${id}`;
    if (section === 'filter') {
      for (const kind of ['clean', 'smudge', 'process']) overrides.set(`${prefix}.${kind}`, '');
      overrides.set(`${prefix}.required`, String(filters === 'refuse'));
    }
    // A failing merge program means a conflict. An empty one would mean a successful merge.
    if (section === 'merge') overrides.set(`${prefix}.driver`, 'false');
    if (section === 'hook') overrides.set(`${prefix}.enabled`, 'false');
    if (section === 'submodule') overrides.set(`${prefix}.ignore`, 'dirty');
  }
  return [...overrides];
}

/** Unlike `-c`, these variables also accept a name that contains an equals sign. */
function configEnv(settings: Array<[string, string]>): NodeJS.ProcessEnv {
  return Object.fromEntries([
    ['GIT_CONFIG_COUNT', String(settings.length)],
    ...settings.flatMap(([name, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, name],
      [`GIT_CONFIG_VALUE_${index}`, value],
    ]),
  ]);
}

async function run(
  root: string,
  location: NodeJS.ProcessEnv,
  args: string[],
  filters: 'off' | 'refuse'
): Promise<HostGitResult> {
  const git = await findGit(root);
  const base = { ...baseEnv(), GIT_CEILING_DIRECTORIES: path.dirname(root), ...location };
  await assertVersion(git, base);
  const start = (command: string[], settings: Array<[string, string]>) =>
    execFileAsync(git, command, {
      cwd: root,
      env: { ...base, ...configEnv(settings) },
      maxBuffer: MAX_OUTPUT,
    });
  const namesIn = async (...source: string[]) =>
    (await start(['config', ...source, '--list', '--name-only', '-z'], FIXED)).stdout.split('\0');
  const names = await namesIn();
  const modules = await fs.lstat(path.join(root, '.gitmodules')).catch(() => null);
  if (modules?.isFile()) names.push(...(await namesIn('--file', '.gitmodules')));
  const { stdout, stderr } = await start(args, [...FIXED, ...overridesFor(names, filters)]);
  return { stdout, stderr };
}

/** Runs one Git command in the project, or in the working copy of a run. */
export async function runHostGit(args: string[], options: HostGitOptions): Promise<HostGitResult> {
  const root = await fs.realpath(options.root);
  const location: NodeJS.ProcessEnv = { GIT_WORK_TREE: root };
  if (options.mainRoot)
    location.GIT_DIR = await metadataOfCopy(await fs.realpath(options.mainRoot), root);
  else await repositoryOf(root);
  return run(root, location, args, options.filters ?? 'off');
}

/** Clones over HTTPS only. */
export async function cloneWithHostGit(args: string[], folder: string): Promise<void> {
  await run(await fs.realpath(folder), { GIT_ALLOW_PROTOCOL: 'https' }, args, 'off');
}
