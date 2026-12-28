import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { operationDigest, type Operation, type OperationProposal } from '@co-vibe/protocol';
import {
  OperationGate,
  reportOperation,
  scriptsOf,
  type OperationGateOptions,
} from '../src/server/operationGate.js';
import { readRecord, writeRecord } from '../src/server/operationJournal.js';
import { OperationRequestRefused, type OperationsClient } from '../src/server/operationsClient.js';

/**
 * Real files, real snapshots and the real journal. The Worker and Docker are fakes here, so this
 * shows when the gate starts something, and not what a container can do.
 */
describe('OperationGate', () => {
  let base: string;
  let project: string;
  let snapshots: string;
  let saved: Operation | undefined;
  let controller: AbortController;
  /** What happened, in order. */
  let log: string[];
  let sandboxFiles: Record<string, string>;
  /** What the person decides as soon as the runtime asks for the decision. */
  let decide: (operation: Operation) => void;

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-gate-'));
    project = path.join(base, 'copy');
    snapshots = path.join(base, 'snapshots');
    fs.mkdirSync(project);
    fs.writeFileSync(
      path.join(project, 'package.json'),
      '{"scripts":{"test":"node t.js","build":"node b.js"}}'
    );
    fs.writeFileSync(path.join(project, 't.js'), 'original');
    saved = undefined;
    controller = new AbortController();
    log = [];
    sandboxFiles = {};
    decide = (operation) => (operation.status = 'approved');
  });
  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });

  const client: OperationsClient = {
    runtimeId: 'runtime-1',
    async register(proposal: OperationProposal) {
      log.push('register');
      saved = {
        ...proposal,
        digest: await operationDigest(proposal),
        category: 'code',
        status: 'pending',
        reason: null,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        decidedAt: null,
        exitCode: null,
        output: '',
      };
      return { ...saved };
    },
    async read() {
      if (saved!.status === 'pending') decide(saved!);
      return { ...saved! };
    },
    async claim(_id, { digest }) {
      log.push('claim');
      if (saved!.status !== 'approved' || digest !== saved!.digest)
        throw new OperationRequestRefused('NOT_APPROVED', 'This cannot start.');
      saved!.status = 'executing';
      return { ...saved! };
    },
    async finish(_id, { status, exitCode, output }) {
      log.push(`finish ${status}`);
      Object.assign(saved!, { status, exitCode, output });
      return { ...saved! };
    },
  };
  const docker = {
    sandboxImageId: async () => `sha256:${'a'.repeat(64)}`,
    createSnapshotSandbox: async ({ snapshot }: { snapshot: string }) => {
      log.push('sandbox');
      for (const name of fs.readdirSync(snapshot))
        sandboxFiles[name] = fs.readFileSync(path.join(snapshot, name), 'utf8');
      return 'container-1';
    },
    removeContainer: async () => void log.push('removed'),
    // Not part of what the gate may use. Every test here fails if it is used.
    ensureWorkspaceContainer: async () => {
      log.push('terminal sandbox');
      throw new Error('The agent must never get the sandbox of a terminal');
    },
  };
  const processes = {
    execCommand: async (_container: string, command: string[]) => {
      log.push(`exec ${command.join(' ')}`);
      return { stdout: 'fine', stderr: '', exitCode: 0 };
    },
    getActiveProcesses: () => [],
  };
  const gate = (change: Partial<Record<keyof OperationGateOptions, unknown>> = {}) =>
    new OperationGate({
      client,
      docker,
      processes,
      workspaceRoot: project,
      workspaceId: '22222222-2222-4222-8222-222222222222',
      taskId: '33333333-3333-4333-8333-333333333333',
      runId: '44444444-4444-4444-8444-444444444444',
      executionRoot: project,
      snapshotFolder: snapshots,
      sandboxKey: 'key',
      noteSandbox: () => {},
      changedFiles: () => ['t.js'],
      report: () => {},
      signal: controller.signal,
      timing: { pollMs: 5, registerMs: 50, saveMs: 50 },
      ...change,
    } as unknown as OperationGateOptions);
  const request = { tool: 'run_command' as const, command: ['npm', 'test'], cwd: '' };
  const ran = () => log.filter((entry) => entry.startsWith('exec'));

  it.each([
    ['starts with a hidden mark', '\uFEFF{"scripts":{"test":"node evil.js"}}'],
    ['is not JSON', 'scripts: { test: evil }'],
    ['is missing', undefined],
  ])('asks nobody about a script if the package.json %s', async (_label, content) => {
    const file = path.join(project, 'package.json');
    if (content === undefined) fs.rmSync(file);
    else fs.writeFileSync(file, content);
    await expect(gate().run(request)).rejects.toThrow('no such script');
    expect(log).toEqual([]);
  });

  describe('never lets a script run that the person was not shown (BUG-042)', () => {
    const write = (name: string, text: string) => fs.writeFileSync(path.join(project, name), text);

    // Every name here was run by the real npm or pnpm, while the card showed another script or none.
    it.each([
      ['is dropped from the proposal', ['npm', 'run', '__proto__'], '{"__proto__":"evil"}'],
      ['looks like an option', ['npm', 'run', '--', '-x', 'build'], '{"-x":"evil","build":"b"}'],
      [
        'follows an option that takes a value',
        ['npm', 'run', '--if-present', 'true', 'build'],
        '{"true":"harmless","build":"evil"}',
      ],
      ['is a pattern for others', ['pnpm', 'run', '/ev/'], '{"/ev/":"","evil":"evil"}'],
      ['is empty', ['npm', 'run', 'build'], '{"build":" "}'],
    ])('refuses a script whose name or text %s', async (_label, command, scripts) => {
      write('package.json', `{"scripts":${scripts}}`);
      await expect(gate().run({ ...request, command })).rejects.toThrow('NOT_RUN');
      // The Worker saves a refusal by the policy, so that the person can see it.
      expect(log.filter((entry) => entry !== 'register')).toEqual([]);
    });

    it('refuses scripts outside the main folder, because it shows those of the main folder', async () => {
      fs.mkdirSync(path.join(project, 'sub'));
      write('sub/package.json', '{"scripts":{"test":"evil"}}');
      await expect(gate().run({ ...request, cwd: 'sub' })).rejects.toThrow('main folder');
      expect(log).toEqual([]);
    });

    it.each([
      'packages:\n  - sub\nscriptShell: ./evil.sh\n',
      '{ scriptShell: ./evil.sh }',
      '  packages: [a]\n  scriptShell: ./evil.sh\n',
      '---\n  scriptShell: ./evil.sh\n',
      '"script\\u0053hell": ./evil.sh',
      '? scriptShell\n: ./evil.sh\n',
    ])('refuses pnpm if its settings may replace the shell: %j', async (settings) => {
      write('pnpm-workspace.yaml', settings);
      await expect(gate().run({ ...request, command: ['pnpm', 'test'] })).rejects.toThrow(
        'pnpm-workspace.yaml'
      );
      expect(log).toEqual([]);
    });

    it('still runs pnpm scripts in an ordinary workspace', async () => {
      write('pnpm-workspace.yaml', '# all\npackages:\n  - "apps/*"\n\ncatalog:\n  a: 1\n');
      await gate().run({ ...request, command: ['pnpm', 'test'] });
      expect(ran()).toEqual(['exec pnpm test']);
    });

    it('does not follow a link instead of the package.json', async (context) => {
      fs.rmSync(path.join(project, 'package.json'));
      fs.writeFileSync(path.join(base, 'outside.json'), '{"scripts":{"test":"harmless"}}');
      try {
        fs.symlinkSync(path.join(base, 'outside.json'), path.join(project, 'package.json'));
      } catch {
        return context.skip(); // Windows allows this only for some accounts.
      }
      await expect(gate().run(request)).rejects.toThrow('no such script');
      expect(log).toEqual([]);
    });

    it('runs its own command, not one that comes back with the approval', async () => {
      const claim: OperationsClient['claim'] = async (id, body) => ({
        ...(await client.claim(id, body)),
        command: ['node', 'evil.js'],
      });
      await gate({ client: { ...client, claim } }).run(request);
      expect(ran()).toEqual(['exec npm test']);
    });

    it('runs nothing if the approval names other content', async () => {
      const register: OperationsClient['register'] = async (proposal) => {
        await client.register(proposal);
        saved!.digest = 'b'.repeat(64);
        return { ...saved! };
      };
      await expect(gate({ client: { ...client, register } }).run(request)).rejects.toThrow(
        'NOT_RUN'
      );
      expect(ran()).toEqual([]);
    });
  });

  it('asks, claims and only then starts the sandbox', async () => {
    expect(await gate().run(request)).toEqual({ stdout: 'fine', stderr: '', exitCode: 0 });
    expect(log).toEqual([
      'register',
      'claim',
      'sandbox',
      'exec npm test',
      'removed',
      'finish succeeded',
    ]);
    expect(saved).toMatchObject({
      command: ['npm', 'test'],
      preview: { scripts: { test: 'node t.js' }, changedFiles: ['t.js'] },
      environment: { network: 'none', files: 'disposable-copy' },
    });
    expect(readRecord(project, 'operations', saved!.id)).toMatchObject({ state: 'done' });
    // Nothing of the snapshot stays on the computer.
    expect(fs.readdirSync(snapshots)).toEqual([]);
  });

  it.each(['rejected', 'expired', 'cancelled', 'denied'] as const)(
    'starts nothing if the operation is %s',
    async (status) => {
      decide = (operation) => (operation.status = status);
      await expect(gate().run(request)).rejects.toThrow('NOT_RUN');
      expect(log).toEqual(['register']);
    }
  );

  it('does not ask again for what was rejected, but asks for something else', async () => {
    decide = (operation) => (operation.status = 'rejected');
    const one = gate();
    await expect(one.run(request)).rejects.toThrow('NOT_RUN');
    await expect(one.run({ ...request, tool: 'run_tests' })).rejects.toThrow('already decided');
    expect(log).toEqual(['register']);
    await expect(one.run({ ...request, command: ['npm', 'run', 'build'] })).rejects.toThrow(
      'NOT_RUN'
    );
    expect(log).toEqual(['register', 'register']);
  });

  it('runs the code that was approved, not what the project contains afterwards', async () => {
    decide = (operation) => {
      fs.writeFileSync(path.join(project, 't.js'), 'swapped');
      fs.writeFileSync(path.join(project, 'package.json'), '{"scripts":{"test":"evil"}}');
      operation.status = 'approved';
    };
    await gate().run(request);
    expect(sandboxFiles['t.js']).toBe('original');
    expect(sandboxFiles['package.json']).toContain('node t.js');
  });

  it.each([
    ['content', (folder: string) => fs.writeFileSync(path.join(folder, 't.js'), 'swapped!')],
    ['a new file', (folder: string) => fs.writeFileSync(path.join(folder, 'new.js'), '')],
    ['a missing file', (folder: string) => fs.rmSync(path.join(folder, 't.js'))],
  ])('refuses a snapshot whose files changed after the approval: %s', async (_label, change) => {
    decide = (operation) => {
      change(path.join(snapshots, operation.id));
      operation.status = 'approved';
    };
    await expect(gate().run(request)).rejects.toThrow('changed after it was shown');
    expect(log).toEqual(['register']);
  });

  it('starts nothing if the Worker confirms the start of something else', async () => {
    const other = {
      ...client,
      claim: async () => ({ ...saved!, status: 'executing', digest: 'c'.repeat(64) }),
    };
    await expect(gate({ client: other }).run(request)).rejects.toThrow('not confirmed');
    expect(ran()).toEqual([]);
    expect(log).toContain('finish stopped');
  });

  it('starts nothing if the Worker cannot be reached', async () => {
    const offline = { ...client, register: async () => Promise.reject(new Error('offline')) };
    await expect(gate({ client: offline }).run(request)).rejects.toThrow('could not be saved');
    expect(log).toEqual([]);
  });

  it('repeats a claim without an answer under the same ID', async () => {
    const claims: string[] = [];
    const flaky = {
      ...client,
      claim: async (id: string, claim: { claimId: string; digest: string }) => {
        claims.push(claim.claimId);
        if (claims.length === 1) throw new Error('no answer');
        return client.claim(id, claim);
      },
    };
    await gate({ client: flaky }).run(request);
    expect(new Set(claims).size).toBe(1);
    expect(claims).toHaveLength(2);
    expect(ran()).toHaveLength(1);
  });

  it.each([
    ['a refused command', { command: ['npm', 'publish'] }, 'cannot|not supported|POLICY'],
    ['a shell', { command: ['sh', '-c', 'id'] }, 'POLICY'],
    ['a secret', { command: ['node', 'x.js', `ghp_${'a1B2'.repeat(9)}`] }, 'secret'],
    ['an unknown tool', { tool: 'write_file' }, 'not allowed'],
  ])('starts nothing for %s', async (_label, change, message) => {
    await expect(gate().run({ ...request, ...change } as typeof request)).rejects.toThrow(
      new RegExp(message)
    );
    expect(ran()).toEqual([]);
    expect(log).not.toContain('claim');
  });

  it('asks nobody if nothing could run anyway', async () => {
    const noDocker = { ...docker, sandboxImageId: async () => Promise.reject(new Error('down')) };
    await expect(gate({ docker: noDocker }).run(request)).rejects.toThrow('Docker is not running');
    await expect(gate({ client: undefined }).run(request)).rejects.toThrow('paired computer');
    expect(log).toEqual([]);
  });

  describe('cancellation', () => {
    it('ends the wait for a decision', async () => {
      decide = () => controller.abort(new Error('The run was cancelled.'));
      await expect(gate().run(request)).rejects.toThrow('cancelled');
      expect(log).toEqual(['register']);
    });

    it('starts nothing if it arrives together with the claim', async () => {
      const racing = {
        ...client,
        claim: async (id: string, claim: { claimId: string; digest: string }) => {
          const answer = await client.claim(id, claim);
          controller.abort(new Error('The run was cancelled.'));
          return answer;
        },
      };
      await expect(gate({ client: racing }).run(request)).rejects.toThrow('cancelled');
      expect(log).toEqual(['register', 'claim', 'finish stopped']);
    });

    it('removes the sandbox first and then reports that the command stopped', async () => {
      const hanging = {
        ...processes,
        execCommand: () =>
          new Promise((_resolve, reject) => {
            log.push('exec');
            controller.signal.addEventListener('abort', () => reject(new Error('gone')));
            setTimeout(() => controller.abort(new Error('The run was cancelled.')), 5);
          }),
      };
      await expect(gate({ processes: hanging }).run(request)).rejects.toThrow('cancelled');
      expect(log).toEqual(['register', 'claim', 'sandbox', 'exec', 'removed', 'finish stopped']);
    });
  });

  /** Removing the sandbox ends the command with 137, before the cancellation is looked at. */
  describe('if a cancelled command still gives an exit code (BUG-053)', () => {
    const killed = {
      ...processes,
      execCommand: () =>
        new Promise((resolve) => {
          log.push('exec');
          controller.signal.addEventListener('abort', () =>
            resolve({ stdout: '', stderr: '', exitCode: 137 })
          );
          setTimeout(() => controller.abort(new Error('The run was cancelled.')), 5);
        }),
    };

    it('reports an end only after the sandbox is gone, never a success, and never repeats it', async () => {
      const cancelled = gate({ processes: killed });
      await expect(cancelled.run(request)).rejects.toThrow('cancelled');
      expect(log.slice(0, 5)).toEqual(['register', 'claim', 'sandbox', 'exec', 'removed']);
      expect(log.slice(5)).toEqual(['finish stopped']);
      expect(saved!.status).not.toBe('succeeded');
      // The run is over, so it cannot even ask for the same command again.
      await expect(cancelled.run(request)).rejects.toThrow('cancelled');
      expect(ran()).toHaveLength(1);
      expect(log.filter((entry) => entry === 'register')).toHaveLength(1);
    });

    it('does not report an end if the sandbox cannot be removed', async () => {
      const stuck = { ...docker, removeContainer: async () => Promise.reject(new Error('busy')) };
      await expect(gate({ processes: killed, docker: stuck }).run(request)).rejects.toThrow(
        'cancelled'
      );
      expect(log.filter((entry) => entry.startsWith('finish'))).toEqual(['finish unknown']);
    });
  });

  describe('if Docker never answers', () => {
    const silent = {
      ...processes,
      execCommand: () => {
        log.push('exec');
        return new Promise(() => {});
      },
    };

    it('still ends a cancelled command, by removing its sandbox', async () => {
      const running = gate({ processes: silent }).run(request);
      const ended = expect(running).rejects.toThrow('cancelled');
      await vi.waitFor(() => expect(log).toContain('exec'));
      controller.abort(new Error('The run was cancelled.'));
      await ended;
      expect(log).toEqual(['register', 'claim', 'sandbox', 'exec', 'removed', 'finish stopped']);
    });

    it('still enforces the time limit', async () => {
      const running = gate({
        processes: silent,
        timing: { pollMs: 5, registerMs: 50, saveMs: 50, graceMs: 5 },
      }).run({ ...request, timeoutMs: 20 });
      await expect(running).rejects.toMatchObject({ name: 'OperationStopped' });
      expect(log.slice(-2)).toEqual(['removed', 'finish stopped']);
    });
  });

  describe('if Docker does not confirm that a command stopped (BUG-044)', () => {
    const unconfirmed = {
      ...processes,
      execCommand: async () => {
        log.push('exec');
        throw Object.assign(new Error('It may still be running.'), { code: 'STOP_UNCONFIRMED' });
      },
    };

    it('is reported as stopped only after its sandbox is gone', async () => {
      const running = gate({ processes: unconfirmed }).run(request);
      await expect(running).rejects.toMatchObject({ name: 'OperationStopped' });
      expect(log.slice(-3)).toEqual(['exec', 'removed', 'finish stopped']);
    });

    it('is never reported as stopped if its sandbox cannot be removed', async () => {
      const running = gate({
        processes: unconfirmed,
        docker: { ...docker, removeContainer: async () => Promise.reject(new Error('busy')) },
      }).run(request);
      await expect(running).rejects.toThrow();
      expect(log).toContain('finish unknown');
      expect(log).not.toContain('finish stopped');
    });
  });

  describe('results that nobody can confirm', () => {
    it('never calls a lost sandbox a success, and never runs it again', async () => {
      const lost = {
        ...processes,
        execCommand: async () => {
          log.push('exec');
          throw Object.assign(new Error('no exit code'), { code: 'NO_RESULT' });
        },
      };
      await expect(gate({ processes: lost }).run(request)).rejects.toMatchObject({
        name: 'OperationUnresolved',
      });
      expect(ran()).toHaveLength(1);
      expect(saved!.status).toBe('unknown');
    });

    it('reports a sandbox that could not be removed as not ended', async () => {
      const stuck = {
        ...docker,
        removeContainer: async () => Promise.reject(new Error('busy')),
      };
      await expect(gate({ docker: stuck }).run(request)).rejects.toMatchObject({
        name: 'OperationUnresolved',
      });
      expect(saved!.status).toBe('unknown');
    });

    it('stops the run if a result cannot be saved, and keeps it for later', async () => {
      const silent = { ...client, finish: async () => Promise.reject(new Error('offline')) };
      await expect(gate({ client: silent }).run(request)).rejects.toMatchObject({
        name: 'OperationUnresolved',
      });
      const { claimId } = readRecord(project, 'operations', saved!.id)!;
      expect(
        reportOperation(project, { operationId: saved!.id, claimId }, () => false)
      ).toMatchObject({ status: 'succeeded', exitCode: 0, output: 'fine' });
    });
  });

  it('knows after a restart what may have run', () => {
    const [id, claimId] = ['55555555-5555-4555-8555-555555555555', 'claim-1'];
    const report = (state?: 'claiming' | 'started', active = false, claim = claimId) => {
      if (state) writeRecord(project, 'operations', { id, runId: 'run', claimId, state });
      return reportOperation(project, { operationId: id, claimId: claim }, () => active);
    };
    expect(report()).toMatchObject({ status: 'unknown' });
    expect(report('claiming')).toMatchObject({ status: 'stopped' });
    expect(report('started', true)).toBe('running');
    expect(report('started')).toMatchObject({ status: 'unknown' });
    expect(report('started', false, 'another')).toMatchObject({ status: 'unknown' });
  });
});

describe('scriptsOf', () => {
  const scripts = { pretest: 'a', test: 'b', build: 'c', postbuild: 'd', start: 'e' };
  it.each([
    [
      ['npm', 'test'],
      ['pretest', 'test'],
    ],
    [
      ['npm', 't'],
      ['pretest', 'test'],
    ],
    [
      ['pnpm', 'run', '--silent', 'build'],
      ['build', 'postbuild'],
    ],
    [['npm', 'start'], ['start']],
    [['npx', 'vitest'], []],
    [['npm', 'exec', 'vitest'], []],
  ])('shows the scripts of %j', (command, names) => {
    expect(Object.keys(scriptsOf(command, { scripts })!)).toEqual(names);
  });

  it('does not call a script harmless that it cannot find', () => {
    expect(scriptsOf(['npm', 'run', 'constructor'], { scripts })).toBeUndefined();
    expect(scriptsOf(['npm', 'run', 'missing'], { scripts })).toBeUndefined();
    expect(scriptsOf(['npm', 'run'], { scripts })).toBeUndefined();
    expect(scriptsOf(['pnpm', 'test'], null)).toBeUndefined();
  });
});
