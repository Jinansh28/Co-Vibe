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

export class ChangeSetManager {
  constructor(private workspacePath: string) {}

  private async execGit(args: string[]) {
    return execFileAsync('git', args, { cwd: this.workspacePath });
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

    let tempDirectory: string | undefined;
    let patchPath: string | undefined;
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
      tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'covibe-review-'));
      patchPath = path.join(tempDirectory, 'approved.diff');
      await fs.writeFile(
        patchPath,
        effectivePatch.endsWith('\n') ? effectivePatch : effectivePatch + '\n',
        'utf8'
      );
      const args = isThreeWay ? ['--3way'] : [];
      // A conflicting preflight must never change the workspace or index.
      const check = await this.execGit(['apply', '--check', ...args, patchPath]);
      if (isThreeWay && /with conflicts/i.test(check.stderr)) return 'conflicted';
      try {
        const applied = await this.execGit(['apply', ...args, patchPath]);
        if (!isThreeWay || !/with conflicts/i.test(applied.stderr)) return 'accepted';
      } catch {
        if (!isThreeWay) return 'conflicted';
      }
      // The preflight established these selected paths were clean. Never reset unrelated files.
      await this.execGit([
        '--literal-pathspecs',
        'restore',
        '--source=' + currentHead,
        '--staged',
        '--worktree',
        '--',
        ...affected,
      ]);
      return 'conflicted';
    } catch {
      return 'conflicted';
    } finally {
      if (patchPath) await fs.unlink(patchPath).catch(() => {});
      if (tempDirectory) await fs.rmdir(tempDirectory).catch(() => {});
    }
  }
}
