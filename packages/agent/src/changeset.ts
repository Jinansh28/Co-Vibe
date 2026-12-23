import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { filterPatchByHunks, parseDiff } from '@co-vibe/git';
import { assertWorkspacePath } from '@co-vibe/security';

const execFileAsync = promisify(execFile);

export type ChangeSetStatus = 'pending' | 'accepted' | 'rejected' | 'stale' | 'conflicted';

export interface ChangeSet {
  id: string;
  taskId: string;
  runId?: string;
  baseRevision: string;
  status: ChangeSetStatus;
  patch: string;
  changedFiles: string[];
}

/** Git stopped while it was writing files, so some of them may already be changed. */
export class PatchOutcomeUnknownError extends Error {
  constructor() {
    super('Git stopped while it applied the change. Some files may already be changed.');
    this.name = 'PatchOutcomeUnknownError';
  }
}

export class ChangeSetManager {
  constructor(private workspacePath: string) {}

  private async execGit(args: string[]) {
    return execFileAsync('git', args, { cwd: this.workspacePath });
  }

  /** Writes the patch to a temporary file, outside the workspace, for one use. */
  private async withPatchFile<T>(patch: string, use: (patchPath: string) => Promise<T>) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'covibe-review-'));
    const patchPath = path.join(directory, 'approved.diff');
    try {
      await fs.writeFile(patchPath, patch.endsWith('\n') ? patch : patch + '\n', 'utf8');
      return await use(patchPath);
    } finally {
      await fs.unlink(patchPath).catch(() => {});
      await fs.rmdir(directory).catch(() => {});
    }
  }

  /**
   * Compares the files with a patch, and changes nothing. `unclear` means that the files match
   * neither the state before the patch nor the state after it.
   */
  async inspectPatch(
    patch: string,
    acceptedHunks?: string[]
  ): Promise<'applied' | 'absent' | 'unclear'> {
    const effective = acceptedHunks ? filterPatchByHunks(patch, acceptedHunks) : patch;
    if (!effective.trim()) return 'unclear';
    return this.withPatchFile(effective, async (patchPath) => {
      const fits = (...args: string[]) =>
        this.execGit(['apply', '--check', ...args, patchPath]).then(
          () => true,
          () => false
        );
      const [before, after] = [await fits(), await fits('--reverse')];
      if (before === after) return 'unclear';
      return after ? 'applied' : 'absent';
    });
  }

  async applyChangeSet(
    changeSet: ChangeSet,
    acceptedHunks?: boolean | string[]
  ): Promise<ChangeSetStatus> {
    if (changeSet.status !== 'pending' && changeSet.status !== 'stale') return changeSet.status;
    let effectivePatch = changeSet.patch;
    if (Array.isArray(acceptedHunks)) {
      if (acceptedHunks.some((id) => !filterPatchByHunks(changeSet.patch, [id]).trim()))
        return 'conflicted';
      effectivePatch = filterPatchByHunks(changeSet.patch, acceptedHunks);
      if (!effectivePatch.trim()) return 'rejected';
    } else if (acceptedHunks === false) return 'rejected';

    try {
      const parsed = parseDiff(effectivePatch);
      // Derive the actual affected paths from the selected patch, not possibly stale summary metadata.
      const affected = Array.from(
        new Set(
          parsed.files.flatMap((file) =>
            [file.oldName, file.newName].filter((name) => name && name !== '/dev/null')
          )
        )
      );
      if (!affected.length || parsed.files.some((file) => !file.oldName || !file.newName))
        return 'conflicted';
      for (const file of affected) {
        // Quoted Git paths require decoding before they can safely identify the actual affected file.
        if (file.startsWith('"') || file.split(/[\\/]/).some((part) => part === '.git'))
          return 'conflicted';
        assertWorkspacePath(this.workspacePath, file);
      }
      const currentHead = (await this.execGit(['rev-parse', 'HEAD'])).stdout.trim();
      const isThreeWay = currentHead !== changeSet.baseRevision;
      // Git's 3-way apply also touches the index. Only use it on clean affected paths.
      if (isThreeWay) {
        const state = await this.execGit([
          '--literal-pathspecs',
          'status',
          '--porcelain',
          '--untracked-files=all',
          '--',
          ...affected,
        ]);
        if (state.stdout.trim()) return 'conflicted';
      }
      const args = isThreeWay ? ['--3way'] : [];
      const outcome = await this.withPatchFile(effectivePatch, async (patchPath) => {
        // A conflicting preflight must never change the workspace or index.
        const check = await this.execGit(['apply', '--check', ...args, patchPath]);
        if (isThreeWay && /with conflicts/i.test(check.stderr)) return 'conflicted';
        try {
          const applied = await this.execGit(['apply', ...args, patchPath]);
          if (!isThreeWay || !/with conflicts/i.test(applied.stderr)) return 'accepted';
        } catch {
          // The preflight had passed, so Git may have stopped halfway.
          if (!isThreeWay) return 'interrupted';
        }
        return 'undo';
      });
      if (outcome === 'interrupted') {
        if ((await this.inspectPatch(effectivePatch)) === 'absent') return 'conflicted';
        throw new PatchOutcomeUnknownError();
      }
      if (outcome !== 'undo') return outcome;
      // The preflight established these selected paths were clean. Never reset unrelated files.
      await this.execGit([
        '--literal-pathspecs',
        'restore',
        '--source=' + currentHead,
        '--staged',
        '--worktree',
        '--',
        ...affected,
      ]).catch(() => {
        throw new PatchOutcomeUnknownError();
      });
      return 'conflicted';
    } catch (error) {
      if (error instanceof PatchOutcomeUnknownError) throw error;
      return 'conflicted';
    }
  }
}
