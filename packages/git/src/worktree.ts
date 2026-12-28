import { runHostGit } from './hostGit.js';

export class GitWorktreeManager {
  constructor(private workspacePath: string) {}

  async createWorktree(baseCommit: string, worktreePath: string): Promise<void> {
    await runHostGit(['worktree', 'add', '--detach', worktreePath, baseCommit], {
      root: this.workspacePath,
    });
  }

  /** Runs Git for a copy that sandboxed code can change. The project supplies the metadata. */
  private inCopy(worktreePath: string, args: string[]) {
    return runHostGit(['--literal-pathspecs', ...args], {
      root: worktreePath,
      mainRoot: this.workspacePath,
    });
  }

  /** The content of a file in a commit, or null if the commit does not have the file. */
  async readCommittedFile(
    worktreePath: string,
    commit: string,
    filePath: string
  ): Promise<string | null> {
    const object = `${commit}:${filePath}`;
    try {
      await this.inCopy(worktreePath, ['cat-file', '-e', object]);
    } catch (error) {
      // Git answered. Any other failure says nothing about the file.
      if (typeof (error as { code?: unknown }).code === 'number') return null;
      throw error;
    }
    return (await this.inCopy(worktreePath, ['cat-file', 'blob', object])).stdout;
  }

  /** Makes a new file visible to `generatePatch`. */
  async trackNewFile(worktreePath: string, filePath: string): Promise<void> {
    await this.inCopy(worktreePath, ['add', '-N', '--', filePath]);
  }

  async generatePatch(
    worktreePath: string,
    baseCommit: string,
    filePath?: string
  ): Promise<string> {
    const { stdout } = await this.inCopy(worktreePath, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=dirty',
      '--binary',
      baseCommit,
      ...(filePath ? ['--', filePath] : []),
    ]);
    // Only the end of the line that Git adds. A `\r` before it belongs to the file.
    return stdout.replace(/\n$/, '');
  }

  async removeWorktree(worktreePath: string): Promise<void> {
    await runHostGit(['worktree', 'remove', '-f', worktreePath], { root: this.workspacePath });
  }
}
