import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ChangeSetManager, type ChangeSet } from '../src/changeset.js';

const execFileAsync = promisify(execFile);

describe('ChangeSetManager', { timeout: 45000 }, () => {
  let workspacePath: string;
  let manager: ChangeSetManager;

  const execGitRaw = async (args: string[]) => {
    const { stdout } = await execFileAsync('git', args, { cwd: workspacePath });
    return stdout;
  };

  const execGit = async (args: string[]) => {
    const { stdout } = await execFileAsync('git', args, { cwd: workspacePath });
    return stdout.trim();
  };

  beforeEach(async () => {
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'covibe-agent-test-'));
    manager = new ChangeSetManager(workspacePath);

    await execGit(['init']);
    await execGit(['config', 'user.name', 'Test User']);
    await execGit(['config', 'user.email', 'test@example.com']);
    await execGit(['config', 'core.autocrlf', 'false']); // Avoid Windows line ending issues
  });

  afterEach(async () => {
    try {
      await fs.rm(workspacePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // Ignore cleanup locks on Windows
    }
  });

  it('should apply a clean patch when base revision matches', async () => {
    // Setup initial state
    await fs.writeFile(path.join(workspacePath, 'test.txt'), 'line 1\nline 2\nline 3\n');
    await execGit(['add', 'test.txt']);
    await execGit(['commit', '-m', 'initial']);
    const baseRevision = await execGit(['rev-parse', 'HEAD']);

    // Create a branch for agent changes
    await execGit(['checkout', '-b', 'agent-branch']);
    await fs.writeFile(path.join(workspacePath, 'test.txt'), 'line 1\nline 2 changed\nline 3\n');
    await execGit(['add', 'test.txt']);
    await execGit(['commit', '-m', 'agent change']);

    // Generate patch
    const patch = (await execGitRaw(['diff', baseRevision, 'HEAD'])).replace(/\r\n/g, '\n') + '\n';

    await execGit(['checkout', '-']);

    const changeSet: ChangeSet = {
      id: 'cs-1',
      taskId: 'task-1',
      baseRevision,
      status: 'pending',
      patch,
      changedFiles: ['test.txt'],
    };

    const status = await manager.applyChangeSet(changeSet);
    expect(status).toBe('accepted');

    const content = await fs.readFile(path.join(workspacePath, 'test.txt'), 'utf-8');
    expect(content.replace(/\r\n/g, '\n')).toBe('line 1\nline 2 changed\nline 3\n');
  });

  it('should apply using 3-way merge when base revision has changed but no conflict', async () => {
    // Setup initial state
    await fs.writeFile(
      path.join(workspacePath, 'test.txt'),
      'line 1\nline 2\nline 3\nline 4\nline 5\n'
    );
    await execGit(['add', 'test.txt']);
    await execGit(['commit', '-m', 'initial']);
    const baseRevision = (await execGit(['rev-parse', 'HEAD'])).trim();

    // Create agent branch and change beginning
    await execGit(['checkout', '-b', 'agent-branch']);
    await fs.writeFile(
      path.join(workspacePath, 'test.txt'),
      'line 1 agent\nline 2\nline 3\nline 4\nline 5\n'
    );
    await execGit(['add', 'test.txt']);
    await execGit(['commit', '-m', 'agent change']);
    const patch = (await execGitRaw(['diff', baseRevision, 'HEAD'])).replace(/\r\n/g, '\n') + '\n';

    await execGit(['checkout', '-']);
    await fs.writeFile(
      path.join(workspacePath, 'test.txt'),
      'line 1\nline 2\nline 3\nline 4\nline 5 human\n'
    );
    await execGit(['add', 'test.txt']);
    await execGit(['commit', '-m', 'human edit']);

    const changeSet: ChangeSet = {
      id: 'cs-2',
      taskId: 'task-1',
      baseRevision,
      status: 'pending',
      patch,
      changedFiles: ['test.txt'],
    };

    const status = await manager.applyChangeSet(changeSet);
    expect(status).toBe('accepted');

    const content = await fs.readFile(path.join(workspacePath, 'test.txt'), 'utf-8');
    expect(content.replace(/\r\n/g, '\n')).toBe(
      'line 1 agent\nline 2\nline 3\nline 4\nline 5 human\n'
    );
  });

  it.each([
    ['fits', 'line 5 human', 'conflicted'],
    ['conflicts', 'line 1 human', 'conflicted'],
  ])(
    'does not run a merge program or a filter of the project for a change that %s',
    async (_name, human, expected) => {
      const lines = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5'];
      const save = async (changed: string) => {
        const text = lines.map((line) => (changed.startsWith(line) ? changed : line)).join('\n');
        await fs.writeFile(path.join(workspacePath, 'test.txt'), `${text}\n`);
        await execGit(['commit', '-am', changed]);
      };
      await fs.writeFile(path.join(workspacePath, 'test.txt'), '');
      await execGit(['add', 'test.txt']);
      await save('base');
      const baseRevision = await execGit(['rev-parse', 'HEAD']);
      await execGit(['checkout', '-b', 'agent-branch']);
      await save('line 1 agent');
      const patch = await execGitRaw(['diff', baseRevision, 'HEAD']);
      await execGit(['checkout', '-']);
      await save(human);
      const before = await fs.readFile(path.join(workspacePath, 'test.txt'), 'utf8');

      const marker = `${workspacePath}-marker`;
      const program = `echo ran > '${marker.replaceAll('\\', '/')}'`;
      await execGit(['config', 'merge.evil.driver', program]);
      await fs.writeFile(path.join(workspacePath, '.git/info/attributes'), '* merge=evil\n');
      const status = await manager.applyChangeSet({
        id: 'cs-driver',
        taskId: 'task-1',
        baseRevision,
        status: 'pending',
        patch,
        changedFiles: ['test.txt'],
      });
      await expect(fs.access(marker)).rejects.toThrow();
      // The program is not run, so Co-Vibe cannot know its result. It never reports a success.
      expect(status).toBe(expected);
      expect(await fs.readFile(path.join(workspacePath, 'test.txt'), 'utf8')).toBe(before);
      expect(await execGit(['status', '--porcelain'])).toBe('');
    }
  );

  it('should reject application without corrupting workspace when 3-way merge has conflicts', async () => {
    // Setup initial state
    await fs.writeFile(path.join(workspacePath, 'test.txt'), 'line 1\nline 2\nline 3\n');
    await execGit(['add', 'test.txt']);
    await execGit(['commit', '-m', 'initial']);
    const baseRevision = await execGit(['rev-parse', 'HEAD']);

    // Agent modifies line 2
    await execGit(['checkout', '-b', 'agent-branch']);
    await fs.writeFile(path.join(workspacePath, 'test.txt'), 'line 1\nline 2 agent\nline 3\n');
    await execGit(['add', 'test.txt']);
    await execGit(['commit', '-m', 'agent change']);
    const patch = (await execGitRaw(['diff', baseRevision, 'HEAD'])).replace(/\r\n/g, '\n') + '\n';

    await execGit(['checkout', '-']);
    await fs.writeFile(path.join(workspacePath, 'test.txt'), 'line 1\nline 2 human\nline 3\n');
    await execGit(['add', 'test.txt']);
    await execGit(['commit', '-m', 'human edit']);
    const humanHead = (await execGit(['rev-parse', 'HEAD'])).trim();

    const changeSet: ChangeSet = {
      id: 'cs-3',
      taskId: 'task-1',
      baseRevision,
      status: 'pending',
      patch,
      changedFiles: ['test.txt'],
    };

    const status = await manager.applyChangeSet(changeSet);
    expect(status).toBe('conflicted');

    // Workspace should not have conflict markers (should be restored to human edit state)
    const content = await fs.readFile(path.join(workspacePath, 'test.txt'), 'utf-8');
    expect(content.replace(/\r\n/g, '\n')).toBe('line 1\nline 2 human\nline 3\n');

    // Make sure we didn't accidentally commit or leave index dirty
    const currentHead = (await execGit(['rev-parse', 'HEAD'])).trim();
    expect(currentHead).toBe(humanHead);
    const gitStatus = (await execGit(['status', '--porcelain'])).trim();
    expect(gitStatus).toBe('');
  });

  it('should apply only selected acceptedHunks when subset is specified', async () => {
    const initialLines =
      [
        'line 1',
        'line 2',
        'line 3',
        'line 4',
        'line 5',
        'line 6',
        'line 7',
        'line 8',
        'line 9',
        'line 10',
      ].join('\n') + '\n';

    await fs.writeFile(path.join(workspacePath, 'multi.txt'), initialLines);
    await execGit(['add', 'multi.txt']);
    await execGit(['commit', '-m', 'initial multi']);
    const baseRevision = await execGit(['rev-parse', 'HEAD']);

    await execGit(['checkout', '-b', 'agent-hunks']);
    const updatedLines =
      [
        'line 1 agent',
        'line 2',
        'line 3',
        'line 4',
        'line 5',
        'line 6',
        'line 7',
        'line 8',
        'line 9',
        'line 10 agent',
      ].join('\n') + '\n';
    await fs.writeFile(path.join(workspacePath, 'multi.txt'), updatedLines);
    await execGit(['add', 'multi.txt']);
    await execGit(['commit', '-m', 'two hunks']);

    const patch = (await execGitRaw(['diff', baseRevision, 'HEAD'])).replace(/\r\n/g, '\n') + '\n';
    await execGit(['checkout', '-']);

    const { extractPatchHunkIds } = await import('@co-vibe/git');
    const hunkIds = extractPatchHunkIds(patch);
    expect(hunkIds.length).toBe(2);

    const status = await manager.applyChangeSet(
      {
        id: 'cs-partial',
        taskId: 'task-1',
        baseRevision,
        status: 'pending',
        patch,
        changedFiles: ['multi.txt'],
      },
      [hunkIds[0]]
    );

    expect(status).toBe('accepted');
    const finalContent = (
      await fs.readFile(path.join(workspacePath, 'multi.txt'), 'utf-8')
    ).replace(/\r\n/g, '\n');
    expect(finalContent).toContain('line 1 agent');
    expect(finalContent).toContain('line 10\n');
    expect(finalContent).not.toContain('line 10 agent');
  });
  it('applies a selected file only and preserves dirty files when a diverged proposal cannot apply', async () => {
    await fs.writeFile(path.join(workspacePath, 'one.txt'), 'one\n');
    await fs.writeFile(path.join(workspacePath, 'two words.txt'), 'two\n');
    await execGit(['add', '.']);
    await execGit(['commit', '-m', 'base']);
    const baseRevision = await execGit(['rev-parse', 'HEAD']);
    await fs.writeFile(path.join(workspacePath, 'one.txt'), 'proposed one\n');
    await fs.writeFile(path.join(workspacePath, 'two words.txt'), 'proposed two\n');
    const patch = await execGitRaw(['diff']);
    await execGit(['restore', '--', 'one.txt', 'two words.txt']);
    const changeSet: ChangeSet = {
      id: 'file-selection',
      taskId: 'task',
      baseRevision,
      status: 'pending',
      patch,
      changedFiles: ['one.txt', 'two words.txt'],
    };
    expect(await manager.applyChangeSet(changeSet, ['one.txt #1 @@ -1 +1 @@'])).toBe('accepted');
    expect(await fs.readFile(path.join(workspacePath, 'one.txt'), 'utf8')).toBe('proposed one\n');
    expect(await fs.readFile(path.join(workspacePath, 'two words.txt'), 'utf8')).toBe('two\n');
    await execGit(['add', 'one.txt']);
    await execGit(['commit', '-m', 'advance HEAD']);
    await fs.writeFile(path.join(workspacePath, 'two words.txt'), 'unsaved human disk edit\n');
    expect(await manager.applyChangeSet(changeSet, ['two words.txt #1 @@ -1 +1 @@'])).toBe(
      'conflicted'
    );
    expect(await fs.readFile(path.join(workspacePath, 'two words.txt'), 'utf8')).toBe(
      'unsaved human disk edit\n'
    );
    expect(await fs.readFile(path.join(workspacePath, 'one.txt'), 'utf8')).toBe('proposed one\n');
  });
});
