import { describe, expect, it } from 'vitest';
import {
  classifyCommand,
  hidesScript,
  OPERATION_POLICY_VERSION,
  OperationPreviewSchema,
  operationDigest,
  OperationProposalSchema,
  toolPolicy,
  type OperationProposal,
} from '../src/index.js';

const proposal = (change: Partial<OperationProposal> = {}): OperationProposal => ({
  id: '11111111-1111-4111-8111-111111111111',
  workspaceId: '22222222-2222-4222-8222-222222222222',
  taskId: '33333333-3333-4333-8333-333333333333',
  runId: '44444444-4444-4444-8444-444444444444',
  runtimeId: 'runtime-1',
  tool: 'run_command',
  command: ['npm', 'test'],
  cwd: '',
  policyVersion: OPERATION_POLICY_VERSION,
  environment: {
    image: `sha256:${'a'.repeat(64)}`,
    network: 'none',
    files: 'disposable-copy',
    memoryMb: 1024,
    timeoutMs: 60_000,
  },
  codeFingerprint: 'b'.repeat(64),
  preview: { scripts: { test: 'vitest run' }, changedFiles: ['a.ts'], moreChangedFiles: 0 },
  ...change,
});

describe('tool policy', () => {
  it('runs only reading and the reviewed copy without asking', () => {
    expect(['read_file', 'list_dir', 'write_file'].map(toolPolicy)).toEqual([
      'automatic',
      'automatic',
      'automatic',
    ]);
    expect(['run_command', 'run_tests', 'automatic_tests'].map(toolPolicy)).toEqual([
      'approval',
      'approval',
      'approval',
    ]);
  });

  it.each([
    '',
    'READ_FILE',
    'read_file ',
    'delete_file',
    'x:read_file',
    'constructor',
    '__proto__',
  ])('refuses the unknown tool %j', (tool) => expect(toolPolicy(tool)).toBe('refused'));
});

describe('classifyCommand', () => {
  it.each([
    [['npm', 'test'], 'code'],
    [['pnpm', 'run', 'build'], 'code'],
    [['node', 'script.js'], 'code'],
    [['npx', 'vitest', 'run'], 'code'],
    [['npx', '--offline', 'vitest', 'run'], 'code'],
    [['npm', 'run', '-s', 'build', '--', '--prefix', 'sub'], 'code'],
    [['git', 'status'], 'local_git'],
    [['git', 'reset', '--hard'], 'local_git'],
    [['git', 'clean', '-fdx'], 'local_git'],
  ])('asks a person about %j', (command, category) => {
    expect(classifyCommand(command)).toEqual({ category, policy: 'approval' });
  });

  it.each([
    [[], 'unknown'],
    [['rm', '-rf', '/'], 'unknown'],
    [['curl', 'https://example.com'], 'unknown'],
    [['docker', 'ps'], 'unknown'],
    [['/usr/bin/node', 'x.js'], 'unknown'],
    // Each of them runs another script than the one that the person would see.
    [['npm', 'run', '--prefix', 'sub', 'build'], 'unknown'],
    [['npm', 'run', 'build', '--prefix=sub'], 'unknown'],
    [['npm', 'run', 'build', '--pref', 'sub'], 'unknown'],
    [['npm', 'test', '-w', 'sub'], 'unknown'],
    [['npm', 'start', '--workspaces'], 'unknown'],
    [['pnpm', 'run', '-C', 'sub', 'build'], 'unknown'],
    [['pnpm', 'run', '--filter', 'sub', 'build'], 'unknown'],
    [['pnpm', 'test', '-r'], 'unknown'],
    [['node', '--run', 'build'], 'unknown'],
    [['npm', 'run', '--', '-x', 'build'], 'unknown'],
    [['npm', 'run', '-s', '--', 'build'], 'unknown'],
    [['npm', 'run', '--if-present', 'true', 'build'], 'unknown'],
    [['pnpm', 'run', '/^build/'], 'unknown'],
    [['npm', 'run'], 'unknown'],
    [['git', 'push'], 'shared_git'],
    [['git', 'fetch'], 'shared_git'],
    [['git', 'config', '--global', 'x', 'y'], 'shared_git'],
    [['git', '-c', 'core.fsmonitor=x', 'status'], 'shared_git'],
    [['git', '-C', '/', 'status'], 'shared_git'],
    [['npm', 'install'], 'network'],
    [['npm', 'publish'], 'network'],
    [['pnpm', '--silent', 'publish'], 'network'],
    [['npx', 'vitest', '--url=https://example.com'], 'network'],
    [['node', 'x.js', 'git@example.com:a/b'], 'network'],
    [['node', '.env'], 'secrets'],
    [['node', 'config/.env.local'], 'secrets'],
    [['node', '--file=keys\\server.pem'], 'secrets'],
    [['node', '--env-file', 'x'], 'secrets'],
    [['node', '--env-file-if-exists=x'], 'secrets'],
    [['npx', 'wrangler', 'deploy'], 'deployment'],
    [['npx', '--offline', 'wrangler', 'deploy'], 'deployment'],
    [['npx', '--yes', 'vercel@latest'], 'deployment'],
    [['pnpm', 'exec', 'supabase', 'db', 'push'], 'deployment'],
    [['npm', 'run', 'deploy'], 'deployment'],
    [['npm', 'run', '--silent', 'release:beta'], 'deployment'],
  ])('refuses %j', (command, category) => {
    expect(classifyCommand(command)).toMatchObject({
      category,
      policy: 'refused',
      reason: expect.any(String),
    });
  });
});

describe('hidesScript', () => {
  it.each([
    [['npm', 'run', 'a'], { a: 'x' }, false],
    [['npm', 'run', '-s', 'true', 'a'], { true: 'x' }, false],
    [['npm', 'run', '-s', 'true', 'a'], { a: 'x' }, true],
    [['npm', 'test'], { pretest: 'x' }, true],
    [['npm', 'start'], { start: ' ' }, true],
    [['pnpm', 'run', 'constructor'], {}, true],
    [
      ['npm', 'run', '__proto__'],
      OperationPreviewSchema.parse(JSON.parse('{"scripts":{"__proto__":"x"}}')).scripts,
      true,
    ],
    [['npm', 'run', '--', '-x'], { '': 'x', '-x': 'x' }, true],
    [['npm', 'exec', 'a'], {}, false],
    [['node', 'a.js'], {}, false],
  ])('%j with %j: %s', (command, scripts, hidden) =>
    expect(hidesScript(command, scripts as Record<string, string>)).toBe(hidden)
  );
});

describe('operationDigest', () => {
  it('does not depend on the order of keys, as a database returns them', async () => {
    const reversed = (value: unknown): unknown =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([key, entry]) => [key, reversed(entry)])
          )
        : value;
    expect(await operationDigest(reversed(proposal()) as OperationProposal)).toBe(
      await operationDigest(proposal())
    );
  });

  it('changes with everything that a person approves', async () => {
    const { environment, preview } = proposal();
    const changes: Array<Partial<OperationProposal>> = [
      { id: '11111111-1111-4111-8111-111111111112' },
      { workspaceId: '22222222-2222-4222-8222-222222222223' },
      { taskId: '33333333-3333-4333-8333-333333333334' },
      { runId: '44444444-4444-4444-8444-444444444445' },
      { runtimeId: 'runtime-2' },
      { tool: 'run_tests' },
      { command: ['npm', 'test', '--', 'x'] },
      // The same characters, divided in another way.
      { command: ['npm test'] },
      { command: ['npm', 'te', 'st'] },
      { cwd: 'src' },
      { policyVersion: OPERATION_POLICY_VERSION + 1 },
      { environment: { ...environment, image: `sha256:${'c'.repeat(64)}` } },
      { environment: { ...environment, memoryMb: 2048 } },
      { environment: { ...environment, timeoutMs: 61_000 } },
      { codeFingerprint: 'd'.repeat(64) },
      { preview: { ...preview, scripts: { test: 'other' } } },
      { preview: { ...preview, changedFiles: ['b.ts'] } },
      { preview: { ...preview, moreChangedFiles: 1 } },
    ];
    const digests = await Promise.all([{}, ...changes].map((c) => operationDigest(proposal(c))));
    expect(new Set(digests).size).toBe(changes.length + 1);
  });

  it('accepts no other sandbox and no image name', () => {
    const { environment } = proposal();
    for (const change of [
      { image: 'node:22' },
      { network: 'bridge' },
      { files: 'project' },
      { timeoutMs: 3_600_000 },
    ])
      expect(
        OperationProposalSchema.safeParse({
          ...proposal(),
          environment: { ...environment, ...change },
        }).success
      ).toBe(false);
    expect(OperationProposalSchema.safeParse({ ...proposal(), command: ['a\0b'] }).success).toBe(
      false
    );
  });
});
