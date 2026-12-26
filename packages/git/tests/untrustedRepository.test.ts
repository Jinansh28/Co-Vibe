import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitManager } from '../src/GitManager.js';
import { GitWorktreeManager } from '../src/worktree.js';

/**
 * A sandbox can write to the project folder, and a cloned repository can contain anything. Each
 * attack below makes plain Git start a program on the host. The program only creates a file.
 */
describe('Git on the host in an untrusted repository', { timeout: 60_000 }, () => {
  let base: string;
  let repo: string;
  let marker: string;
  /** Works in the shell that Git uses, also on Windows. */
  let program: string;

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  const write = (file: string, content: string, mode?: number) => {
    const target = path.join(repo, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { mode });
  };
  const slashes = (file: string) => file.replaceAll('\\', '/');
  const ran = () => fs.existsSync(marker);

  beforeEach(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-git-')));
    repo = path.join(base, 'repo');
    marker = path.join(base, 'marker');
    program = `echo ran > '${slashes(marker)}'`;
    fs.mkdirSync(repo);
    git('init', '--quiet');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'core.autocrlf', 'false');
    write('a.txt', 'one\n');
    write('b.txt', 'two\n');
    git('add', '.');
    git('commit', '--quiet', '-m', 'base');
  });

  afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

  const hooks = ['pre-commit', 'commit-msg', 'post-commit', 'post-checkout', 'post-index-change'];
  const attacks: Array<[string, () => void]> = [
    ['a file system monitor', () => git('config', 'core.fsmonitor', `${program}; false`)],
    [
      'hooks',
      () => hooks.forEach((hook) => write(`.git/hooks/${hook}`, `#!/bin/sh\n${program}\n`, 0o755)),
    ],
    [
      'hooks in the project files',
      () => {
        hooks.forEach((hook) => write(`.husky/${hook}`, `#!/bin/sh\n${program}\n`, 0o755));
        git('config', 'core.hooksPath', '.husky');
      },
    ],
    [
      'a filter',
      () => {
        write('.gitattributes', '*.txt filter=evil\n');
        for (const kind of ['clean', 'smudge'])
          git('config', `filter.evil.${kind}`, `${program}; cat`);
      },
    ],
    [
      'a filter process that is required',
      () => {
        write('.git/info/attributes', '* filter=evil\n');
        git('config', 'filter.evil.process', program);
        git('config', 'filter.evil.required', 'true');
      },
    ],
    [
      'a filter whose name contains an equals sign',
      () => {
        write('.gitattributes', '*.txt filter=a=b\n');
        for (const kind of ['clean', 'smudge'])
          git('config', `filter.a=b.${kind}`, `${program}; cat`);
      },
    ],
    [
      'a filter in an included file',
      () => {
        write('.gitattributes', '*.txt filter=evil\n');
        write('more.config', `[filter "evil"]\n\tclean = "${program}; cat"\n`);
        git('config', 'include.path', '../more.config');
      },
    ],
    ['an external diff', () => git('config', 'diff.external', program)],
    [
      'a diff driver',
      () => {
        write('.gitattributes', '*.txt diff=evil\n');
        git('config', 'diff.evil.command', program);
        git('config', 'diff.evil.textconv', program);
      },
    ],
    [
      'a signing program',
      () => {
        const script = path.join(base, 'sign.sh');
        fs.writeFileSync(script, `#!/bin/sh\n${program}\nexit 1\n`, { mode: 0o755 });
        git('config', 'commit.gpgSign', 'true');
        git('config', 'gpg.program', slashes(script));
      },
    ],
    [
      'a nested repository',
      () => {
        const nested = path.join(repo, 'nested');
        fs.mkdirSync(nested);
        const inNested = (...args: string[]) =>
          execFileSync('git', args, { cwd: nested, stdio: 'pipe' });
        inNested('init', '--quiet');
        inNested('config', 'user.name', 'Test');
        inNested('config', 'user.email', 'test@example.invalid');
        write('nested/c.txt', 'three\n');
        inNested('add', '.');
        inNested('commit', '--quiet', '-m', 'nested');
        git('add', 'nested');
        write(
          '.gitmodules',
          '[submodule "nested"]\n\tpath = nested\n\turl = ./x\n\tignore = none\n'
        );
        git('add', '.gitmodules');
        git('commit', '--quiet', '-m', 'nested');
        git('config', 'submodule.nested.ignore', 'none');
        inNested('config', 'core.fsmonitor', `${program}; false`);
        inNested('config', 'filter.evil.clean', `${program}; cat`);
        write('nested/.gitattributes', '*.txt filter=evil\n');
        write('nested/c.txt', 'changed\n');
      },
    ],
    [
      'a program for loading missing objects',
      () => {
        const blob = git('rev-parse', 'HEAD:a.txt').trim();
        fs.rmSync(path.join(repo, '.git/objects', blob.slice(0, 2), blob.slice(2)), {
          force: true,
        });
        git('config', 'core.repositoryFormatVersion', '1');
        git('config', 'extensions.partialClone', 'evil');
        git('config', 'remote.evil.promisor', 'true');
        git('config', 'remote.evil.url', slashes(base));
        git('config', 'remote.evil.uploadpack', program + ';');
      },
    ],
    [
      'a program named like Git in the project folder',
      () => {
        const windows = `@echo ran> "${marker}"\r\n`;
        for (const name of ['git.cmd', 'git.bat']) write(name, windows);
        write('git', `#!/bin/sh\n${program}\n`, 0o755);
      },
    ],
  ];

  describe.each(attacks)('%s', (_name, prepare) => {
    it('does not run for the operations on a project', async () => {
      prepare();
      fs.rmSync(marker, { force: true });
      write('a.txt', 'changed\n');
      const manager = new GitManager(repo);
      const started: string[] = [];
      const steps: Array<[string, () => Promise<unknown>]> = [
        ['status', () => manager.getStatus()],
        ['diff', () => manager.getDiff()],
        ['branch', () => manager.createBranch('work')],
        ['commit', () => manager.commit('change', { stageAll: true })],
        ['current branch', () => manager.getCurrentBranch()],
      ];
      for (const [name, step] of steps) {
        // Refusing is safe. Starting the program is not.
        await step().catch(() => {});
        if (ran()) started.push(name);
        fs.rmSync(marker, { force: true });
      }
      expect(started).toEqual([]);
    });

    it('does not run for the working copy of an agent', async () => {
      prepare();
      fs.rmSync(marker, { force: true });
      const copy = path.join(base, 'copy');
      const manager = new GitWorktreeManager(repo);
      const started: string[] = [];
      const steps: Array<[string, () => Promise<unknown>]> = [
        ['create', () => manager.createWorktree('HEAD', copy)],
        [
          'patch',
          async () => {
            fs.writeFileSync(path.join(copy, 'a.txt'), 'changed\n');
            await manager.generatePatch(copy, 'HEAD', 'a.txt');
          },
        ],
        ['remove', () => manager.removeWorktree(copy)],
      ];
      for (const [name, step] of steps) {
        await step().catch(() => {});
        if (ran()) started.push(name);
        fs.rmSync(marker, { force: true });
      }
      expect(started).toEqual([]);
    });
  });

  /** Settings that would run the program in every operation below. */
  const plantEverything = (folder = repo) => {
    const config = (...args: string[]) => execFileSync('git', ['config', ...args], { cwd: folder });
    config('core.fsmonitor', `${program}; false`);
    config('diff.external', program);
    config('commit.gpgSign', 'true');
    config('gpg.program', 'false');
    config('core.hooksPath', '.husky');
    fs.mkdirSync(path.join(folder, '.husky'));
    for (const hook of hooks)
      fs.writeFileSync(path.join(folder, '.husky', hook), `#!/bin/sh\n${program}\nexit 1\n`, {
        mode: 0o755,
      });
  };

  it('still does ordinary work in a project with hostile settings', async () => {
    plantEverything();
    git('add', '.husky');
    fs.rmSync(marker, { force: true });
    const manager = new GitManager(repo);
    write('a.txt', 'changed\n');
    write('new file.txt', 'new\n');
    expect(await manager.getStatus()).toEqual({
      staged: hooks.map((hook) => `.husky/${hook}`).sort(),
      modified: ['a.txt'],
      untracked: ['"new file.txt"'],
    });
    expect(await manager.getDiff()).toContain('-one\n+changed');
    await manager.createBranch('work');
    await manager.commit('change', { stageAll: true, authorName: 'A', authorEmail: 'a@b.invalid' });
    expect(await manager.getCurrentBranch()).toBe('work');
    expect(ran()).toBe(false);
    git('config', 'core.fsmonitor', 'false');
    expect(git('log', '--format=%an %s')).toBe('A change\nTest base\n');
    expect(git('show', 'HEAD:new file.txt')).toBe('new\n');
    git('fsck', '--strict');
  });

  describe('the working copy of an agent', () => {
    let copy: string;
    let manager: GitWorktreeManager;
    beforeEach(async () => {
      copy = path.join(base, 'copy');
      manager = new GitWorktreeManager(repo);
      await manager.createWorktree('HEAD', copy);
    });

    /** What sandboxed code can leave behind instead of the pointer file. */
    const replacements: Array<[string, () => void]> = [
      [
        'a repository of its own',
        () => {
          fs.rmSync(path.join(copy, '.git'));
          fs.cpSync(path.join(repo, '.git'), path.join(copy, '.git'), { recursive: true });
          plantEverything(copy);
        },
      ],
      [
        'a pointer to a repository in the copy',
        () => {
          const fake = path.join(copy, 'node_modules/fake');
          fs.cpSync(path.join(repo, '.git'), fake, { recursive: true });
          fs.rmSync(path.join(copy, '.git'));
          fs.writeFileSync(path.join(copy, '.git'), 'gitdir: node_modules/fake\n');
          plantEverything(copy);
        },
      ],
      ['nothing', () => fs.rmSync(path.join(copy, '.git'))],
    ];

    it.each(replacements)('uses the project when .git became %s', async (_name, replace) => {
      replace();
      fs.rmSync(marker, { force: true });
      fs.writeFileSync(path.join(copy, 'a.txt'), 'changed\n');
      fs.writeFileSync(path.join(copy, 'new.txt'), 'new\n');
      expect(await manager.readCommittedFile(copy, 'HEAD', 'a.txt')).toBe('one\n');
      expect(await manager.readCommittedFile(copy, 'HEAD', 'new.txt')).toBeNull();
      await manager.trackNewFile(copy, 'new.txt');
      expect(await manager.generatePatch(copy, 'HEAD', 'a.txt')).toContain('-one\n+changed');
      expect(await manager.generatePatch(copy, 'HEAD', 'new.txt')).toContain('new file mode');
      expect(ran()).toBe(false);
      expect(git('status', '--porcelain')).toBe('');
    });

    it('does not run a text converter for the committed content', async () => {
      git('config', 'diff.evil.textconv', program);
      fs.writeFileSync(path.join(copy, '.gitattributes'), '* diff=evil\n');
      expect(await manager.readCommittedFile(copy, 'HEAD', 'a.txt')).toBe('one\n');
      expect(ran()).toBe(false);
    });

    it('refuses a folder that is not a copy of the project', async () => {
      const other = path.join(base, 'other');
      fs.cpSync(copy, other, { recursive: true });
      await expect(manager.generatePatch(other, 'HEAD')).rejects.toThrow('does not belong');
      await expect(manager.readCommittedFile(other, 'HEAD', 'a.txt')).rejects.toThrow('not belong');
    });

    it('works for a project that is itself a linked working copy', async () => {
      const second = path.join(base, 'second');
      const nested = new GitWorktreeManager(copy);
      await nested.createWorktree('HEAD', second);
      fs.writeFileSync(path.join(second, 'a.txt'), 'changed\n');
      expect(await nested.generatePatch(second, 'HEAD')).toContain('+changed');
      expect((await new GitManager(copy).getStatus()).modified).toEqual([]);
    });
  });

  describe('a project that leads Git to another folder', () => {
    let victim: string;
    beforeEach(() => {
      victim = path.join(base, 'victim');
      fs.cpSync(repo, victim, { recursive: true });
      fs.writeFileSync(path.join(victim, 'secret.txt'), 'private\n');
    });
    const inVictim = (...args: string[]) =>
      execFileSync('git', args, { cwd: victim, encoding: 'utf8' });

    const redirects: Array<[string, () => void]> = [
      [
        'a pointer file',
        () => {
          fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true });
          write('.git', `gitdir: ${slashes(victim)}/.git\n`);
        },
      ],
      ['a shared folder', () => write('.git/commondir', `${slashes(victim)}/.git\n`)],
      [
        'a pointer file to metadata with a shared folder',
        () => {
          fs.renameSync(path.join(repo, '.git'), path.join(repo, 'x'));
          write('.git', 'gitdir: x/worktrees/y\n');
          fs.cpSync(path.join(victim, '.git/index'), path.join(repo, 'x/worktrees/y/index'));
          write('x/worktrees/y/HEAD', 'ref: refs/heads/stolen\n');
          write('x/worktrees/y/gitdir', `${slashes(repo)}/.git\n`);
          write('x/worktrees/y/commondir', `${slashes(victim)}/.git\n`);
        },
      ],
      [
        'a link',
        () => {
          fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true });
          fs.symlinkSync(path.join(victim, '.git'), path.join(repo, '.git'), 'junction');
        },
      ],
    ];
    it.each(redirects)('refuses %s', async (_name, redirect) => {
      redirect();
      const manager = new GitManager(repo);
      await expect(manager.getStatus()).rejects.toThrow('leads to another repository');
      await expect(manager.commit('x', { stageAll: true })).rejects.toThrow('another repository');
      expect(inVictim('log', '--format=%s')).toBe('base\n');
    });

    it('ignores a work tree in the settings and in the environment', async () => {
      git('config', 'core.worktree', slashes(victim));
      process.env.GIT_DIR = path.join(victim, '.git');
      process.env.GIT_EXTERNAL_DIFF = program;
      try {
        write('a.txt', 'changed\n');
        const manager = new GitManager(repo);
        expect(await manager.getStatus()).toMatchObject({ modified: ['a.txt'], untracked: [] });
        expect(await manager.getDiff()).toContain('+changed');
        await manager.commit('change', { stageAll: true });
      } finally {
        delete process.env.GIT_DIR;
        delete process.env.GIT_EXTERNAL_DIFF;
      }
      expect(ran()).toBe(false);
      expect(inVictim('log', '--format=%s')).toBe('base\n');
      expect(git('ls-tree', '--name-only', 'HEAD')).toBe('a.txt\nb.txt\n');
    });

    it('does not use the repository of a parent folder', async () => {
      const inner = path.join(repo, 'inner');
      fs.mkdirSync(inner);
      await expect(new GitManager(inner).getStatus()).rejects.toThrow('not a Git repository');
    });
  });

  it('does not commit content that needed a filter', async () => {
    write('.gitattributes', '*.bin filter=big\n');
    git('config', 'filter.big.clean', 'echo pointer');
    git('config', 'filter.big.smudge', 'cat');
    write('x.bin', 'large\n');
    const manager = new GitManager(repo);
    await expect(manager.commit('x', { stageAll: true })).rejects.toThrow(/filter 'big' failed/);
    expect(git('log', '--format=%s')).toBe('base\n');
    expect((await manager.getStatus()).untracked).toEqual(['.gitattributes', 'x.bin']);
  });

  it.runIf(process.platform === 'win32')('starts Git by its full path', async () => {
    const name = Object.keys(process.env).find((key) => /^NoDefaultCurrentDirectory/i.test(key));
    const before = name && process.env[name];
    if (name) delete process.env[name];
    try {
      for (const file of ['git.cmd', 'git.bat']) write(file, `@echo ran> "${marker}"\r\n`);
      fs.copyFileSync(path.join(process.env.SystemRoot!, 'System32/whoami.exe'), `${repo}/git.exe`);
      expect((await new GitManager(repo).getStatus()).untracked).toHaveLength(3);
      expect(ran()).toBe(false);
    } finally {
      if (name) process.env[name] = before;
    }
  });
});
