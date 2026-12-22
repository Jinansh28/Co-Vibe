import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertWorkspacePath, assertModelWorkspacePath } from '../src/path-policy.js';

describe('assertWorkspacePath', () => {
  it('throws PATH_NOT_ALLOWED on path traversal outside root', () => {
    expect(() => assertWorkspacePath('/workspace/root', '../../etc/passwd')).toThrow(
      'PATH_NOT_ALLOWED'
    );
  });

  it('resolves valid relative paths correctly', () => {
    const root = path.resolve('/workspace/root');
    const resolved = assertWorkspacePath(root, 'src/app.ts');
    expect(resolved).toBe(path.join(root, 'src', 'app.ts'));
  });

  it('resolves valid absolute paths correctly if they are within root', () => {
    const root = path.resolve('/workspace/root');
    const absPath = path.join(root, 'src', 'app.ts');
    const resolved = assertWorkspacePath(root, absPath);
    expect(resolved).toBe(absPath);
  });

  it('allows safe path traversal (..) that remains inside the root', () => {
    const root = path.resolve('/workspace/root');
    const resolved = assertWorkspacePath(root, 'src/../lib/app.ts');
    expect(resolved).toBe(path.join(root, 'lib', 'app.ts'));
  });

  it('throws on null bytes', () => {
    expect(() => assertWorkspacePath('/workspace/root', 'src/app.ts\0')).toThrow(
      'PATH_NOT_ALLOWED'
    );
  });

  it('allows the root path itself', () => {
    const root = path.resolve('/workspace/root');
    const resolved = assertWorkspacePath(root, '.');
    expect(resolved).toBe(root);
  });

  it('rejects directory symlinks or junctions pointing outside workspace root', () => {
    const tempParent = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-symlink-test-'));
    const workspaceRoot = path.join(tempParent, 'workspace');
    const outsideDir = path.join(tempParent, 'outside');
    fs.mkdirSync(workspaceRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top-secret', 'utf8');

    const linkPath = path.join(workspaceRoot, 'escape-link');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      fs.symlinkSync(outsideDir, linkPath, linkType);
      expect(() => assertWorkspacePath(workspaceRoot, 'escape-link/secret.txt')).toThrow(
        'PATH_NOT_ALLOWED'
      );
    } finally {
      fs.rmSync(tempParent, { recursive: true, force: true });
    }
  });
  it('fails closed for a dangling link whose nonexistent target is outside the workspace', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-dangling-'));
    const workspace = path.join(parent, 'workspace');
    const outside = path.join(parent, 'outside');
    fs.mkdirSync(workspace);
    fs.mkdirSync(outside);
    try {
      fs.symlinkSync(
        outside,
        path.join(workspace, 'link'),
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      fs.rmdirSync(outside);
      expect(() => assertWorkspacePath(workspace, 'link/file.txt')).toThrow('PATH_NOT_ALLOWED');
      expect(() => assertWorkspacePath(workspace, 'link')).toThrow('PATH_NOT_ALLOWED');
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });
  it('protects sensitive files even through a link within the workspace', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-protected-'));
    try {
      fs.mkdirSync(path.join(root, '.git'));
      fs.writeFileSync(path.join(root, '.git', 'config'), 'fixture');
      fs.symlinkSync(
        path.join(root, '.git'),
        path.join(root, 'alias'),
        process.platform === 'win32' ? 'junction' : 'dir'
      );
      expect(() => assertModelWorkspacePath(root, 'alias/config')).toThrow(
        'PROTECTED_WORKSPACE_FILE'
      );
      expect(() => assertModelWorkspacePath(root, '.env.local')).toThrow(
        'PROTECTED_WORKSPACE_FILE'
      );
      expect(assertModelWorkspacePath(root, 'source.ts')).toBe(path.join(root, 'source.ts'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
