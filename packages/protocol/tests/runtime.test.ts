import { describe, it, expect } from 'vitest';
import {
  RuntimeStartSchema,
  ProcessExecSchema,
  GitCommandSchema,
  PathValidationSchema,
  GitBranchBodySchema,
  GitCommitBodySchema,
  GitCloneBodySchema,
  ChangeSetAcceptBodySchema,
  SafeRepoUrlSchema,
  isSafeGitRepoUrl,
} from '../src/index.js';

describe('Protocol Runtime Schemas', () => {
  it('validates a valid RuntimeStartSchema object', () => {
    const valid = {
      runtimeId: 'rt_local_dev',
      token: 'secret-token-at-least-16-chars-long',
      capabilities: ['docker', 'git', 'terminal'],
      version: '0.1.0',
      os: 'linux' as const,
    };

    const parsed = RuntimeStartSchema.parse(valid);
    expect(parsed.runtimeId).toBe('rt_local_dev');
    expect(parsed.capabilities).toContain('docker');
  });

  it('rejects RuntimeStartSchema with short token', () => {
    const invalid = {
      runtimeId: 'rt_local_dev',
      token: 'short',
      capabilities: [],
      version: '0.1.0',
      os: 'windows' as const,
    };

    expect(() => RuntimeStartSchema.parse(invalid)).toThrow();
  });

  it('validates ProcessExecSchema with defaults', () => {
    const valid = {
      command: 'pnpm',
      args: ['test'],
    };

    const parsed = ProcessExecSchema.parse(valid);
    expect(parsed.command).toBe('pnpm');
    expect(parsed.timeoutMs).toBe(30000);
  });

  it('validates GitCommandSchema operation enum', () => {
    const valid = {
      operation: 'checkout' as const,
      args: ['-b', 'feature-branch'],
    };

    const parsed = GitCommandSchema.parse(valid);
    expect(parsed.operation).toBe('checkout');

    const invalid = {
      operation: 'invalid-git-op',
      args: [],
    };
    expect(() => GitCommandSchema.parse(invalid)).toThrow();
  });

  it('validates PathValidationSchema', () => {
    const valid = {
      path: 'src/components/Button.tsx',
      workspaceRoot: '/app/workspace',
    };

    const parsed = PathValidationSchema.parse(valid);
    expect(parsed.path).toBe('src/components/Button.tsx');
    expect(parsed.allowAbsolute).toBe(false);
  });

  it('validates isSafeGitRepoUrl and SafeRepoUrlSchema against safe and unsafe repository URLs', () => {
    expect(isSafeGitRepoUrl('https://github.com/co-vibe/workspace.git')).toBe(true);
    expect(isSafeGitRepoUrl('https://gitlab.com/org/sub/repo')).toBe(true);

    expect(isSafeGitRepoUrl('')).toBe(false);
    expect(isSafeGitRepoUrl('https://github.com/org/repo with spaces')).toBe(false);
    expect(isSafeGitRepoUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeGitRepoUrl('/var/repos/local')).toBe(false);
    expect(isSafeGitRepoUrl('C:\\repos\\local')).toBe(false);
    expect(isSafeGitRepoUrl('not-a-valid-url')).toBe(false);
    expect(isSafeGitRepoUrl('http://github.com/org/repo')).toBe(false);
    expect(isSafeGitRepoUrl('https://user:pass@github.com/org/repo')).toBe(false);
    expect(isSafeGitRepoUrl('https://localhost/org/repo')).toBe(false);
    expect(isSafeGitRepoUrl('https://127.0.0.1/org/repo')).toBe(false);
    expect(isSafeGitRepoUrl('https://github.com/only-owner')).toBe(false);

    expect(() => SafeRepoUrlSchema.parse('https://github.com/co-vibe/app')).not.toThrow();
    expect(() => SafeRepoUrlSchema.parse('http://github.com/co-vibe/app')).toThrow();
  });

  it('validates GitBranchBodySchema, GitCommitBodySchema, GitCloneBodySchema, and ChangeSetAcceptBodySchema', () => {
    expect(GitBranchBodySchema.parse({ branchName: 'feat/e2e-gate' }).branchName).toBe(
      'feat/e2e-gate'
    );
    expect(() => GitBranchBodySchema.parse({ branchName: '-bad-flag' })).toThrow();
    expect(() => GitBranchBodySchema.parse({ branchName: 'feat..escape' })).toThrow();
    expect(() => GitBranchBodySchema.parse({ branchName: 'branch.lock' })).toThrow();

    expect(GitCommitBodySchema.parse({ message: 'feat: add check', stageAll: true }).stageAll).toBe(
      true
    );
    expect(
      GitCloneBodySchema.parse({ repoUrl: 'https://github.com/co-vibe/app', branch: 'main' }).branch
    ).toBe('main');
    expect(
      ChangeSetAcceptBodySchema.parse({
        acceptedHunks: ['src/index.ts#1'],
        expectedBaseRevision: 'abc123',
      }).acceptedHunks
    ).toEqual(['src/index.ts#1']);
  });
});
