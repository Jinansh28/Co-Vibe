import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { GitManager } from '../src/GitManager.js';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execa } from 'execa';

describe('GitManager', { timeout: 30000 }, () => {
  let tempDir: string;
  let git: GitManager;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'git-manager-test-'));
    await execa('git', ['init'], { cwd: tempDir });
    // CI runners have no global Git identity.
    await execa('git', ['config', 'user.name', 'Test'], { cwd: tempDir });
    await execa('git', ['config', 'user.email', 'test@example.invalid'], { cwd: tempDir });

    // Set up initial commit
    await fs.writeFile(path.join(tempDir, 'file.txt'), 'initial content');
    await execa('git', ['add', '.'], { cwd: tempDir });
    await execa('git', ['commit', '-m', 'initial commit'], { cwd: tempDir });

    git = new GitManager(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('should get status', async () => {
    await fs.writeFile(path.join(tempDir, 'file.txt'), 'modified content');
    await fs.writeFile(path.join(tempDir, 'new.txt'), 'new content');

    const status = await git.getStatus();

    expect(status.modified).toContain('file.txt');
    expect(status.untracked).toContain('new.txt');
    expect(status.staged).toHaveLength(0);
  });

  it('should get diff', async () => {
    await fs.writeFile(path.join(tempDir, 'file.txt'), 'modified content');

    const diff = await git.getDiff();

    expect(diff).toContain('diff --git a/file.txt b/file.txt');
    expect(diff).toContain('-initial content');
    expect(diff).toContain('+modified content');
  });

  it('should create branch', async () => {
    await git.createBranch('feature');
    const { stdout } = await execa('git', ['branch', '--show-current'], { cwd: tempDir });
    expect(stdout).toBe('feature');
  });

  it('should commit', async () => {
    await fs.writeFile(path.join(tempDir, 'file.txt'), 'modified content');
    await execa('git', ['add', '.'], { cwd: tempDir });
    await git.commit('my commit message');

    const { stdout } = await execa('git', ['log', '-1', '--pretty=%B'], { cwd: tempDir });
    expect(stdout.trim()).toBe('my commit message');
  });

  it('tracks staged files, current branch, existing-branch checkout fallback, and custom author commit', async () => {
    await git.createBranch('feat/custom');
    const initialBranch = await git.getCurrentBranch();
    expect(initialBranch).toBe('feat/custom');

    // Calling createBranch on an already-existing branch falls back to checkout
    await execa('git', ['checkout', '-b', 'other-branch'], { cwd: tempDir });
    await git.createBranch('feat/custom');
    expect(await git.getCurrentBranch()).toBe('feat/custom');

    await fs.writeFile(path.join(tempDir, 'staged.txt'), 'staged change');
    await execa('git', ['add', 'staged.txt'], { cwd: tempDir });
    const status = await git.getStatus();
    expect(status.staged).toContain('staged.txt');

    await git.commit('staged commit', {
      stageAll: true,
      authorName: 'Test Bot',
      authorEmail: 'bot@co-vibe.dev',
    });
    const { stdout } = await execa('git', ['log', '-1', '--pretty=%an:%ae'], { cwd: tempDir });
    expect(stdout.trim()).toBe('Test Bot:bot@co-vibe.dev');
  });

  it('rejects non-HTTPS or credential-embedded clone URLs and redacts auth tokens in clone errors', async () => {
    await expect(git.clone('http://github.com/org/repo.git')).rejects.toThrow(
      'Only clean HTTPS repository URLs without embedded credentials are allowed'
    );
    await expect(git.clone('https://user:pass@github.com/org/repo.git')).rejects.toThrow(
      'Only clean HTTPS repository URLs without embedded credentials are allowed'
    );

    const secretToken = 'ghp_secret_test_token_987654321';
    const localMissingRemote = 'https://127.0.0.1:1/nonexistent/repo.git';
    await expect(
      git.clone(localMissingRemote, {
        branch: 'main',
        targetDir: 'clone-out',
        authToken: secretToken,
      })
    ).rejects.toSatisfy((err: Error) => {
      return !err.message.includes(secretToken);
    });
  });
});
