import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitManager, GitWorktreeManager } from '@co-vibe/git';
import { DockerManager, resolveSandboxImage } from '../src/docker/DockerManager.js';
import { skipWithoutDocker } from './helpers/docker.js';

/**
 * Uses a real container, and the same classes as the runtime. It needs a running Docker engine and
 * a local image that has a shell. `SANDBOX_DOCKER_IMAGE` chooses the image. Nothing is downloaded.
 */
describe('a real sandbox and Git on the host', { timeout: 60_000 }, () => {
  const docker = new DockerManager();
  let available = false;
  let base: string | undefined;
  const containers: string[] = [];

  beforeAll(async () => {
    try {
      await docker.getDockerInstance().getImage(resolveSandboxImage()).inspect();
      available = true;
    } catch {
      available = false;
    }
  }, 30_000);

  afterEach(async () => {
    for (const id of containers.splice(0)) await docker.removeContainer(id);
    if (base) fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });

  const setup = () => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-sandbox-git-')));
    const repo = path.join(base, 'repo');
    const marker = path.join(base, 'marker');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    const program = `echo ran > '${marker.replaceAll('\\', '/')}'`;
    return { base, repo, marker, git, program };
  };
  /**
   * The sandbox runs as another user, which Docker Desktop hides and Linux does not (BUG-043). With
   * access to every file, only the sandbox itself can protect `.git`, not the owner of the files.
   */
  const share = (folder: string) => {
    if (process.platform !== 'win32') execFileSync('chmod', ['-R', 'a+rwX', folder]);
  };
  const commit = ({ repo, git }: ReturnType<typeof setup>) => {
    git('init', '--quiet');
    git('config', 'core.autocrlf', 'false');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'base');
  };
  const inSandbox = async (id: string, script: string) =>
    docker.execCommand(id, ['sh', '-c', script], { timeoutMs: 20_000 });
  const start = async (key: string, folder: string) => {
    const id = await docker.ensureWorkspaceContainer(key, folder);
    if (!containers.includes(id)) containers.push(id);
    return id;
  };
  /** Shell code that makes `.git/config` start the program on the host. */
  const hostile = (program: string) =>
    `printf '[core]\\n\\tfsmonitor = "%s; false"\\n' "${program}" >> .git/config`;

  it('cannot change the .git of an agent copy', async ({ skip }) => {
    if (!available) skipWithoutDocker(skip);
    const project = setup();
    commit(project);
    const copy = path.join(project.base, 'copy');
    const worktrees = new GitWorktreeManager(project.repo);
    await worktrees.createWorktree('HEAD', copy);
    share(copy);
    const before = fs.readFileSync(path.join(copy, '.git'), 'utf8');
    const id = await start(`git-copy-${Date.now()}`, copy);

    for (const attack of ['rm -rf .git', 'mv .git moved', 'echo x > .git', 'ln -sf /tmp .git']) {
      const { exitCode } = await inSandbox(id, attack);
      expect([attack, exitCode === 0]).toEqual([attack, false]);
    }
    expect((await inSandbox(id, 'echo changed > a.txt; echo new > new.txt')).exitCode).toBe(0);
    expect(fs.readFileSync(path.join(copy, '.git'), 'utf8')).toBe(before);
    expect(await worktrees.generatePatch(copy, 'HEAD', 'a.txt')).toContain('-one\n+changed');
    await worktrees.trackNewFile(copy, 'new.txt');
    expect(await worktrees.generatePatch(copy, 'HEAD', 'new.txt')).toContain('new file mode');
    expect(fs.existsSync(project.marker)).toBe(false);
  });

  it('cannot change the settings or hooks of the project', async ({ skip }) => {
    if (!available) skipWithoutDocker(skip);
    const project = setup();
    commit(project);
    share(project.repo);
    const id = await start(`git-project-${Date.now()}`, project.repo);
    for (const attack of [
      hostile(project.program),
      'echo x > .git/hooks/pre-commit',
      'mkdir .git/x',
      'mv .git moved',
    ]) {
      const { exitCode } = await inSandbox(id, attack);
      expect([attack, exitCode === 0]).toEqual([attack, false]);
    }
    expect((await inSandbox(id, 'cat .git/HEAD && echo changed > a.txt')).exitCode).toBe(0);
    const manager = new GitManager(project.repo);
    expect((await manager.getStatus()).modified).toEqual(['a.txt']);
    await manager.commit('change', { stageAll: true });
    expect(project.git('log', '--format=%s')).toBe('change\nbase\n');
    expect(fs.existsSync(project.marker)).toBe(false);
  });

  it('gains nothing from a .git that it makes itself', async ({ skip }) => {
    if (!available) skipWithoutDocker(skip);
    const project = setup();
    share(project.repo);
    const key = `git-new-${Date.now()}`;
    const id = await start(key, project.repo);
    const make = [
      // So that this test can delete the files of the other user at the end.
      'umask 000',
      'mkdir -p .git/objects .git/refs/heads',
      "echo 'ref: refs/heads/main' > .git/HEAD",
      "printf '[core]\\n\\trepositoryformatversion = 0\\n' > .git/config",
      hostile(project.program),
      'echo x > a.txt',
    ].join(' && ');
    expect(await inSandbox(id, make)).toMatchObject({ exitCode: 0, stderr: '' });

    // Plain Git shows that the attack is real. This is what the runtime did before BUG-039.
    if (process.platform === 'win32') {
      project.git('status', '--porcelain');
      expect(fs.existsSync(project.marker)).toBe(true);
      fs.rmSync(project.marker);
    }
    await docker.protectGitMetadata(key, project.repo);
    await expect(docker.inspectContainer(id)).rejects.toMatchObject({ statusCode: 404 });
    // On Linux Git also refuses the folder, because another user owns it.
    await new GitManager(project.repo).getStatus().catch(() => {});
    expect(fs.existsSync(project.marker)).toBe(false);

    const next = await start(key, project.repo);
    expect((await inSandbox(next, hostile(project.program))).exitCode).not.toBe(0);
  });
});
