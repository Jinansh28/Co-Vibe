import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** The sandbox keeps its copy in memory, so a project must stay well below that limit. */
export const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;
export const MAX_SNAPSHOT_FILES = 50_000;

const base = () => path.join(os.tmpdir(), 'co-vibe-snapshots');
/** One folder per run, so a later process can remove what a crash left behind. */
export const snapshotsOf = (workspaceRoot: string, isolationId: string) =>
  path.join(base(), `${path.basename(workspaceRoot)}-${isolationId}`);

interface Entry {
  /** With `/`, on every system. */
  name: string;
  kind: 'folder' | 'file' | 'link';
  size: number;
  executable: boolean;
}

/** Everything except Git's own data. A special file, such as a socket, is refused. */
async function list(root: string): Promise<Entry[]> {
  const entries: Entry[] = [];
  let bytes = 0;
  const visit = async (folder: string) => {
    for (const name of (await fs.readdir(path.join(root, folder))).sort()) {
      if (name.toLowerCase() === '.git') continue;
      const relative = folder ? `${folder}/${name}` : name;
      const stat = await fs.lstat(path.join(root, relative));
      const kind = stat.isSymbolicLink()
        ? 'link'
        : stat.isDirectory()
          ? 'folder'
          : stat.isFile()
            ? 'file'
            : undefined;
      if (!kind) throw new Error(`${relative} is not a normal file`);
      const size = kind === 'file' ? stat.size : 0;
      bytes += size;
      entries.push({ name: relative, kind, size, executable: Boolean(stat.mode & 0o111) });
      if (bytes > MAX_SNAPSHOT_BYTES || entries.length > MAX_SNAPSHOT_FILES)
        throw new Error('The project is too large for a command of the agent');
      if (kind === 'folder') await visit(relative);
    }
  };
  await visit('');
  return entries;
}

/** Changes with the name, kind, mode or content of any file. */
export async function fingerprintOf(root: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for (const { name, kind, executable } of await list(root)) {
    const file = path.join(root, name);
    const content =
      kind === 'file'
        ? crypto
            .createHash('sha256')
            .update(await fs.readFile(file))
            .digest('hex')
        : kind === 'link'
          ? await fs.readlink(file)
          : '';
    hash.update(`${JSON.stringify([name, kind, kind === 'file' && executable, content])}\n`);
  }
  return hash.digest('hex');
}

/** Other users of this computer must not be able to read a snapshot or to exchange its files. */
async function privateBase(): Promise<void> {
  await fs.mkdir(base(), { recursive: true, mode: 0o700 });
  // On Windows, the temporary folder already belongs to one user.
  if (!process.getuid) return;
  const stat = await fs.lstat(base());
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw new Error('The folder for snapshots belongs to somebody else');
}

/**
 * Copies the project to a new folder that nothing writes to again. Links are copied as links, so
 * they lead nowhere outside the sandbox. The fingerprint is that of the copy.
 */
export async function takeSnapshot(
  source: string,
  runFolder: string,
  id: string
): Promise<{ folder: string; fingerprint: string }> {
  const entries = await list(source);
  await privateBase();
  const folder = path.join(runFolder, id);
  await fs.mkdir(runFolder, { recursive: true });
  await fs.mkdir(folder);
  for (const { name, kind, executable } of entries) {
    const [from, to] = [path.join(source, name), path.join(folder, name)];
    if (kind === 'folder') await fs.mkdir(to);
    else if (kind === 'link') await fs.symlink(await fs.readlink(from), to);
    else
      await fs.writeFile(to, await fs.readFile(from), {
        flag: 'wx',
        mode: executable ? 0o755 : 0o644,
      });
  }
  return { folder, fingerprint: await fingerprintOf(folder) };
}

export async function removeSnapshots(folder: string): Promise<void> {
  await fs
    .rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    .catch(() => {});
}
