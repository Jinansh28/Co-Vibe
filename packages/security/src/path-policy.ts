import fs from 'node:fs';
import path from 'node:path';

function findNearestExistingPath(targetPath: string): string | null {
  let current = targetPath;
  while (true) {
    if (fs.lstatSync(current, { throwIfNoEntry: false })) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function isWithinRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

export function assertWorkspacePath(rootPath: string, requestedPath: string): string {
  if (requestedPath.indexOf('\0') !== -1) {
    throw new Error('PATH_NOT_ALLOWED');
  }

  // Canonicalize both paths lexically first
  const canonicalRoot = path.resolve(rootPath);
  const canonicalRequested = path.resolve(rootPath, requestedPath);

  if (!isWithinRoot(canonicalRoot, canonicalRequested)) {
    throw new Error('PATH_NOT_ALLOWED');
  }

  // When workspace root exists on disk, resolve symlinks to prevent symlink escapes outside root
  if (fs.existsSync(canonicalRoot)) {
    const existingTarget = findNearestExistingPath(canonicalRequested);
    if (existingTarget) {
      const realRoot = fs.realpathSync(canonicalRoot);
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(existingTarget);
      } catch {
        throw new Error('PATH_NOT_ALLOWED');
      }
      if (!isWithinRoot(realRoot, realTarget)) {
        throw new Error('PATH_NOT_ALLOWED');
      }
    }
  }

  return canonicalRequested;
}

/** Paths likely to contain credentials or Git's private repository metadata. */
export function isSensitiveWorkspacePath(relativePath: string): boolean {
  return relativePath
    .split(/[\\/]/)
    .some(
      (segment) =>
        /^(?:\.env(?:\..*)?|\.git|\.npmrc|\.ssh|\.aws|id_rsa|id_ed25519)$/i.test(segment) ||
        /\.(?:pem|key)$/i.test(segment)
    );
}

/** Additional model-only protection; human workspace file APIs retain their existing scope. */
export function assertModelWorkspacePath(rootPath: string, requestedPath: string): string {
  const safePath = assertWorkspacePath(rootPath, requestedPath);
  const relative = path.relative(path.resolve(rootPath), safePath);
  if (isSensitiveWorkspacePath(relative)) throw new Error('PROTECTED_WORKSPACE_FILE');
  const nearest = findNearestExistingPath(safePath);
  if (nearest && fs.existsSync(rootPath)) {
    const resolved = path.relative(fs.realpathSync(rootPath), fs.realpathSync(nearest));
    if (isSensitiveWorkspacePath(resolved)) throw new Error('PROTECTED_WORKSPACE_FILE');
  }
  return safePath;
}
