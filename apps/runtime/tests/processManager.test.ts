import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { StreamBuffer } from '../src/process/streamBuffer.js';
import { ProcessManager } from '../src/process/ProcessManager.js';
import {
  DockerManager,
  DEFAULT_SANDBOX_IMAGE,
  resolveSandboxImage,
} from '../src/docker/DockerManager.js';
import type { WsEnvelope, TerminalOutputPayload } from '@co-vibe/protocol';
import { skipWithoutDocker } from './helpers/docker.js';

describe('StreamBuffer Unit Tests', () => {
  it('buffers and separates stdout stream chunks', () => {
    const chunks: string[] = [];
    const payloads: TerminalOutputPayload[] = [];
    const envelopes: WsEnvelope<TerminalOutputPayload>[] = [];

    const buffer = new StreamBuffer({
      processId: 'proc-123',
      stream: 'stdout',
      workspaceId: '11111111-1111-1111-1111-111111111111',
      clientId: 'client-abc',
      onChunk: (c) => chunks.push(c),
      onPayload: (p) => payloads.push(p),
      onEnvelope: (e) => envelopes.push(e),
    });

    buffer.write('hello ');
    buffer.write('world\n');
    buffer.end();

    expect(chunks).toEqual(['hello ', 'world\n']);
    expect(buffer.getBufferedContent()).toBe('hello world\n');
    expect(buffer.getTotalBytes()).toBe(12);

    expect(payloads.length).toBe(2);
    expect(payloads[0].processId).toBe('proc-123');
    expect(payloads[0].stream).toBe('stdout');
    expect(payloads[0].data).toBe('hello ');

    expect(envelopes.length).toBe(2);
    expect(envelopes[0].type).toBe('terminal.output');
    expect(envelopes[0].workspaceId).toBe('11111111-1111-1111-1111-111111111111');
    expect(envelopes[0].payload.data).toBe('hello ');
  });

  it('buffers stderr stream chunks separately', () => {
    const chunks: string[] = [];
    const buffer = new StreamBuffer({
      processId: 'proc-456',
      stream: 'stderr',
      onChunk: (c) => chunks.push(c),
    });

    buffer.write('error occurred');
    expect(chunks).toEqual(['error occurred']);
    expect(buffer.getBufferedContent()).toBe('error occurred');
  });

  it('enforces sliding window throttling when byte limit is exceeded', () => {
    const chunks: string[] = [];
    const buffer = new StreamBuffer({
      processId: 'proc-throttle',
      stream: 'stdout',
      maxBytesPerMinute: 20, // 20 bytes limit
      windowDurationMs: 1000,
      onChunk: (c) => chunks.push(c),
    });

    // Write 15 bytes
    buffer.write('123456789012345');
    expect(buffer.isThrottled()).toBe(false);
    expect(chunks.length).toBe(1);

    // Write another 10 bytes -> exceeds 20 bytes limit
    buffer.write('abcdefghij');
    expect(buffer.isThrottled()).toBe(true);
    expect(chunks.length).toBe(2);
    expect(chunks[1]).toContain('Stream throttled: output exceeded 20 bytes/min limit');

    // Subsequent write while throttled does not emit chunk
    buffer.write('more_dropped_bytes');
    expect(chunks.length).toBe(2);
  });

  it('BUG-098: says once that output is left out, also if a small piece would still fit', () => {
    vi.useFakeTimers();
    try {
      const chunks: string[] = [];
      const buffer = new StreamBuffer({
        processId: 'proc-throttle',
        stream: 'stdout',
        maxBytesPerMinute: 20,
        windowDurationMs: 1000,
        onChunk: (c) => chunks.push(c),
      });
      for (const piece of ['123456789012345', 'abcdefghij', 'ab', 'abcdefghij', 'cd'])
        buffer.write(piece);
      expect(chunks).toHaveLength(2);
      expect(chunks[1]).toContain('Stream throttled');
      vi.advanceTimersByTime(1001);
      buffer.write('next minute');
      expect(chunks[2]).toBe('next minute');
      expect(buffer.getBufferedContent()).toContain('abcdefghijcd');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ProcessManager Unit Tests (Mocked Docker)', () => {
  it('validates required containerId and command', async () => {
    const manager = new ProcessManager();

    await expect(manager.spawnProcess('', ['ls'])).rejects.toThrow(
      'Container ID is required to spawn process'
    );
    await expect(manager.spawnProcess('cont-1', [])).rejects.toThrow('Command cannot be empty');
    await expect(manager.execCommand('', ['ls'])).rejects.toThrow(
      'Container ID is required to execute command'
    );
  });

  it('streams separate stdout and stderr chunks and resolves with exitCode', async () => {
    const mockStream = new EventEmitter() as any;
    mockStream.destroy = vi.fn();

    const mockExec = {
      start: vi.fn().mockResolvedValue(mockStream),
      inspect: vi.fn().mockResolvedValue({ ExitCode: 0 }),
    };

    const mockContainer = {
      exec: vi.fn().mockResolvedValue(mockExec),
    };

    const mockDocker = {
      getContainer: vi.fn().mockReturnValue(mockContainer),
      modem: {
        demuxStream: vi.fn((stream, stdoutPass, stderrPass) => {
          // Simulate separate stdout and stderr chunks
          setTimeout(() => {
            stdoutPass.write(Buffer.from('stdout_msg\n'));
            stderrPass.write(Buffer.from('stderr_msg\n'));
            mockStream.emit('end');
          }, 10);
        }),
      },
    } as any;

    const manager = new ProcessManager(mockDocker);
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    const result = await manager.execCommand('test-container', ['test', 'cmd'], {
      timeoutMs: 5000,
      onStdout: (chunk) => stdoutChunks.push(chunk),
      onStderr: (chunk) => stderrChunks.push(chunk),
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('stdout_msg\n');
    expect(result.stderr).toBe('stderr_msg\n');
    expect(stdoutChunks).toEqual(['stdout_msg\n']);
    expect(stderrChunks).toEqual(['stderr_msg\n']);
  });

  it.each([
    ['Docker cannot tell the exit code', async () => ({ ExitCode: null })],
    ['Docker is gone', async () => Promise.reject(new Error('no such container'))],
  ])('reports no success if %s', async (_label, inspect) => {
    const stream = new EventEmitter() as any;
    stream.destroy = vi.fn();
    const manager = new ProcessManager({
      getContainer: () => ({
        exec: async () => ({ start: async () => stream, inspect }),
      }),
      modem: { demuxStream: () => void setTimeout(() => stream.emit('end'), 5) },
    } as any);
    await expect(
      manager.execCommand('test-container', ['node', 'a.js'], { timeoutMs: 5000 })
    ).rejects.toMatchObject({ code: 'NO_RESULT' });
  });

  it('rejects with TIMEOUT error and executes process tree killer on timeout', async () => {
    const mockStream = new EventEmitter() as any;
    mockStream.destroy = vi.fn();

    const killExec = {
      start: vi.fn().mockResolvedValue(null),
      inspect: vi.fn().mockResolvedValue({ Running: false, ExitCode: 0 }),
    };

    const mainExec = {
      start: vi.fn().mockResolvedValue(mockStream),
      inspect: vi.fn().mockResolvedValue({ Running: false, ExitCode: 137 }),
    };

    let execCallCount = 0;
    const mockContainer = {
      exec: vi.fn().mockImplementation(() => {
        execCallCount++;
        if (execCallCount === 1) return Promise.resolve(mainExec);
        return Promise.resolve(killExec);
      }),
    };

    const mockDocker = {
      getContainer: vi.fn().mockReturnValue(mockContainer),
      modem: {
        demuxStream: vi.fn(),
      },
    } as any;

    const manager = new ProcessManager(mockDocker);

    const startTime = Date.now();
    let error: any = null;

    try {
      await manager.execCommand('test-container', ['sleep', '300'], {
        timeoutMs: 50, // fast timeout for unit test
      });
    } catch (err) {
      error = err;
    }

    const duration = Date.now() - startTime;
    expect(error).toBeDefined();
    expect(error.code).toBe('TIMEOUT');
    expect(error.message).toContain('timed out after 50ms');
    expect(duration).toBeLessThan(1000);
    expect(mockStream.destroy).toHaveBeenCalled();
    expect(mockContainer.exec).toHaveBeenCalledTimes(2); // main exec + kill exec
    const killCallArgs = mockContainer.exec.mock.calls[1]?.[0];
    expect(killCallArgs.Cmd[2]).toContain('kill -9');
  });

  it('RT-04: defaults process timeout to 60000ms when timeoutMs is omitted', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const mockStream = new EventEmitter() as any;
    mockStream.destroy = vi.fn();

    const mockExec = {
      start: vi.fn().mockResolvedValue(mockStream),
      inspect: vi.fn().mockResolvedValue({ ExitCode: 0 }),
    };

    const mockDocker = {
      getContainer: vi.fn().mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockExec),
      }),
      modem: {
        demuxStream: vi.fn(() => {
          queueMicrotask(() => mockStream.emit('end'));
        }),
      },
    } as any;

    const manager = new ProcessManager(mockDocker);
    const result = await manager.execCommand('test-container', ['node', '-v']);
    expect(result.exitCode).toBe(0);
    expect(setTimeoutSpy.mock.calls.some((call) => call[1] === 60000)).toBe(true);
    setTimeoutSpy.mockRestore();
  });

  it('supports manual killProcess with KILLED error', async () => {
    const mockStream = new EventEmitter() as any;
    mockStream.destroy = vi.fn();

    const killExec = {
      start: vi.fn().mockResolvedValue(null),
      inspect: vi.fn().mockResolvedValue({ Running: false, ExitCode: 0 }),
    };
    const mainExec = {
      start: vi.fn().mockResolvedValue(mockStream),
      inspect: vi.fn().mockResolvedValue({ Running: false, ExitCode: 137 }),
    };

    let execCallCount = 0;
    const mockContainer = {
      exec: vi.fn().mockImplementation(() => {
        execCallCount++;
        if (execCallCount === 1) return Promise.resolve(mainExec);
        return Promise.resolve(killExec);
      }),
    };

    const mockDocker = {
      getContainer: vi.fn().mockReturnValue(mockContainer),
      modem: {
        demuxStream: vi.fn(),
      },
    } as any;

    const manager = new ProcessManager(mockDocker);
    const proc = await manager.spawnProcess('test-container', ['long-task'], {
      processId: 'proc-to-kill',
      timeoutMs: 10000,
    });

    expect(proc.status).toBe('running');
    expect(manager.getActiveProcesses().length).toBe(1);

    // Call killProcess
    const waitPromise = proc.wait();
    await manager.killProcess('proc-to-kill', 'SIGKILL');

    await expect(waitPromise).rejects.toMatchObject({
      code: 'KILLED',
    });
    expect(manager.getActiveProcesses().length).toBe(0);
  });

  describe('a command that was stopped (BUG-044)', () => {
    interface Engine {
      /** What happens to the output of the command when the signal is sent. */
      output?: 'end' | 'error' | 'stays open';
      /** The request to send the signal. */
      request?: 'accepted' | 'refused' | 'never answered';
      /** What the script in the sandbox found. 0 means that all processes are gone. */
      script?: number | null;
      /** What Docker says about the command afterwards. */
      command?: 'gone' | 'running' | 'not known';
    }
    const setup = ({
      output: event = 'end',
      request = 'accepted',
      script = 0,
      command = 'gone',
    }: Engine = {}) => {
      const output = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      let calls = 0;
      const manager = new ProcessManager({
        getContainer: () => ({
          exec: async () => {
            if (calls++ === 0)
              return {
                start: async () => output,
                inspect: async () => {
                  if (command === 'not known') throw new Error('no such exec');
                  return command === 'gone'
                    ? { Running: false, ExitCode: 137 }
                    : { Running: true, ExitCode: null };
                },
              };
            if (request === 'refused') throw new Error('Docker refused the request');
            return {
              start: async () => {
                if (event !== 'stays open') output.emit(event, new Error('connection closed'));
                await new Promise((resolve) => {
                  if (request === 'accepted') setTimeout(resolve, 50);
                });
                return null;
              },
              inspect: async () => ({ Running: false, ExitCode: script }),
            };
          },
        }),
        modem: { demuxStream: () => {} },
      } as any);
      return manager;
    };
    afterEach(() => vi.useRealTimers());

    it.each(['end', 'error'] as const)('timed out, also if its output has an %s', async (event) => {
      const manager = setup({ output: event });
      const proc = await manager.spawnProcess('c', ['npm', 'test'], { timeoutMs: 20 });
      await expect(proc.wait()).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(proc.status).toBe('timed_out');
      expect(manager.getActiveProcesses()).toEqual([]);
    });

    it.each(['end', 'error'] as const)(
      'was killed, also if its output has an %s',
      async (event) => {
        const manager = setup({ output: event });
        const proc = await manager.spawnProcess('c', ['npm', 'test'], { timeoutMs: 10_000 });
        const ended = expect(proc.wait()).rejects.toMatchObject({ code: 'KILLED' });
        expect(await manager.killProcess(proc.processId)).toBe(true);
        await ended;
        expect(proc.status).toBe('killed');
        expect(manager.getActiveProcesses()).toEqual([]);
      }
    );

    it('is stopped only once, and both callers get the same answer', async () => {
      const manager = setup();
      const proc = await manager.spawnProcess('c', ['npm', 'test'], { timeoutMs: 10_000 });
      const ended = expect(proc.wait()).rejects.toMatchObject({ code: 'KILLED' });
      expect(await Promise.all([proc.kill(), proc.kill()])).toEqual([true, true]);
      await ended;
    });

    const notConfirmed: Array<[string, Engine]> = [
      ['Docker never answers', { request: 'never answered' }],
      ['Docker refuses the request', { request: 'refused' }],
      ['the output ends, but Docker never answers', { output: 'end', request: 'never answered' }],
      [
        'the output stays open and Docker never answers',
        { output: 'stays open', request: 'never answered' },
      ],
      ['the process number is missing in the sandbox', { script: 3 }],
      ['a process survives the signal', { script: 4 }],
      ['Docker cannot tell how the script ended', { script: null }],
      ['Docker says that the command still runs', { command: 'running' }],
      ['Docker does not know the command any more', { command: 'not known' }],
    ];
    it.each(notConfirmed)('is never reported as stopped if %s', async (_name, engine) => {
      vi.useFakeTimers();
      for (const how of ['time limit', 'kill']) {
        const manager = setup(engine);
        const proc = await manager.spawnProcess('c', ['npm', 'test'], {
          timeoutMs: how === 'kill' ? 60_000 : 20,
        });
        const ended = expect(proc.wait()).rejects.toMatchObject({
          code: 'STOP_UNCONFIRMED',
          message: expect.stringContaining('may still be running'),
        });
        const killed = how === 'kill' ? proc.kill() : undefined;
        await vi.advanceTimersByTimeAsync(5_200);
        await ended;
        expect(await (killed ?? false)).toBe(false);
        expect(proc.status).toBe('unconfirmed');
      }
    });
  });

  it('stops a command that is still being started, without ending the runtime (BUG-087)', async () => {
    const output = new PassThrough();
    let created!: () => void;
    const slow = new Promise<void>((resolve) => (created = resolve));
    const scripts: string[] = [];
    let running = true;
    const command = {
      start: async () => output,
      inspect: async () => (running ? { Running: true } : { Running: false, ExitCode: 137 }),
    };
    const killer = {
      start: async () => {
        running = false;
        const answer = new PassThrough();
        answer.end();
        return answer;
      },
      inspect: async () => ({ Running: false, ExitCode: 0 }),
    };
    let calls = 0;
    const docker = {
      getContainer: () => ({
        exec: async ({ Cmd }: { Cmd: string[] }) => {
          if (calls++ > 0) {
            scripts.push(Cmd[2]);
            return killer;
          }
          await slow;
          return command;
        },
      }),
      modem: { demuxStream: () => {} },
    };
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const manager = new ProcessManager(docker);
      const spawned = manager.spawnProcess('container', ['sleep', '99'], { processId: 'early' });
      const stopped = manager.killProcess('early');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(scripts).toHaveLength(0);
      created();
      expect(await stopped).toBe(true);
      const proc = await spawned;
      expect(proc.status).toBe('killed');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
      await expect(proc.wait()).rejects.toMatchObject({ code: 'KILLED' });
      expect(manager.getActiveProcesses()).toHaveLength(0);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('streamLogs attaches and unsubscribes stream listeners', async () => {
    const mockStream = new EventEmitter() as any;
    const mockExec = {
      start: vi.fn().mockResolvedValue(mockStream),
      inspect: vi.fn().mockResolvedValue({ ExitCode: 0 }),
    };

    let stdoutPassRef: PassThrough | null = null;
    const mockDocker = {
      getContainer: vi.fn().mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockExec),
      }),
      modem: {
        demuxStream: vi.fn((stream, stdoutPass) => {
          stdoutPassRef = stdoutPass;
        }),
      },
    } as any;

    const manager = new ProcessManager(mockDocker);
    const proc = await manager.spawnProcess('test-container', ['node', 'index.js'], {
      processId: 'log-proc',
    });

    const receivedLogs: Array<{ stream: string; chunk: string }> = [];
    const unsubscribe = manager.streamLogs('log-proc', (stream, chunk) => {
      receivedLogs.push({ stream, chunk });
    });

    // Write chunk
    stdoutPassRef!.write(Buffer.from('log line 1\n'));
    expect(receivedLogs).toEqual([{ stream: 'stdout', chunk: 'log line 1\n' }]);

    // Unsubscribe
    unsubscribe();
    stdoutPassRef!.write(Buffer.from('log line 2\n'));
    expect(receivedLogs.length).toBe(1);

    mockStream.emit('end');
    await proc.wait();
  });

  it('supports attachStdin + writeStdin and redacts Gemini/GitHub secrets in streamed output', async () => {
    const writtenChunks: string[] = [];
    const mockStream = new EventEmitter() as any;
    mockStream.write = vi.fn((chunk: string) => {
      writtenChunks.push(chunk);
      return true;
    });
    mockStream.destroy = vi.fn();

    const mockExec = {
      start: vi.fn().mockResolvedValue(mockStream),
      inspect: vi.fn().mockResolvedValue({ ExitCode: 0 }),
    };

    const containerExecSpy = vi.fn().mockResolvedValue(mockExec);
    let stdoutPassRef: PassThrough | null = null;
    const mockDocker = {
      getContainer: vi.fn().mockReturnValue({
        exec: containerExecSpy,
      }),
      modem: {
        demuxStream: vi.fn((_stream, stdoutPass) => {
          stdoutPassRef = stdoutPass;
        }),
      },
    } as any;

    const manager = new ProcessManager(mockDocker);
    const stdoutChunks: string[] = [];
    const proc = await manager.spawnProcess('test-container', ['node', 'app.js'], {
      processId: 'stdin-proc',
      attachStdin: true,
      onStdout: (chunk) => stdoutChunks.push(chunk),
    });

    expect(containerExecSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        AttachStdin: true,
      })
    );
    expect(mockExec.start).toHaveBeenCalledWith(
      expect.objectContaining({
        hijack: true,
        stdin: true,
      })
    );

    const wrote = manager.writeStdin('stdin-proc', 'user input');
    expect(wrote).toBe(true);
    expect(writtenChunks).toEqual(['user input\n']);

    stdoutPassRef!.write(
      Buffer.from(
        'key=AIzaSyDummyKeyForUnitTesting1234567890abcd pat=github_pat_11ABCDEFG0123456789_xyzABCDEFGHIJKLMNOPQRSTUV\n'
      )
    );
    expect(stdoutChunks[0]).toBe('key=[REDACTED_SECRET] pat=[REDACTED_SECRET]\n');

    mockStream.emit('end');
    const result = await proc.wait();
    expect(result.stdout).toBe('key=[REDACTED_SECRET] pat=[REDACTED_SECRET]\n');
    expect(manager.writeStdin('stdin-proc', 'after-exit')).toBe(false);
  });
});

describe('ProcessManager Integration Tests (Live Container)', () => {
  let dockerManager: DockerManager;
  let isDockerAvailable = false;
  let containerId: string | null = null;
  let liveSandboxImage = DEFAULT_SANDBOX_IMAGE;

  beforeAll(async () => {
    dockerManager = new DockerManager();
    try {
      const pingPromise = dockerManager.getDockerInstance().ping();
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 5000)
      );
      await Promise.race([pingPromise, timeoutPromise]);

      const candidates = Array.from(
        new Set([resolveSandboxImage(), 'co-vibe-sandbox', DEFAULT_SANDBOX_IMAGE])
      );
      for (const candidate of candidates) {
        try {
          await dockerManager.getDockerInstance().getImage(candidate).inspect();
          liveSandboxImage = candidate;
          isDockerAvailable = true;
          break;
        } catch {
          // Try next candidate image
        }
      }
    } catch (_err) {
      isDockerAvailable = false;
    }

    if (isDockerAvailable) {
      containerId = await dockerManager.createContainer({
        workspaceId: 'test-proc-ws',
        image: liveSandboxImage,
      });
      await dockerManager.startContainer(containerId);
    }
  }, 30000);

  afterAll(async () => {
    if (containerId && isDockerAvailable) {
      try {
        await dockerManager.stopContainer(containerId, 1);
        await dockerManager.removeContainer(containerId, true);
      } catch (_e) {
        void _e;
      }
    }
  });

  it('TEST-RUN-001: executes command and captures separate stdout and stderr chunks', async ({
    skip,
  }) => {
    if (!isDockerAvailable || !containerId) {
      skipWithoutDocker(skip);
      return;
    }

    const processManager = new ProcessManager(dockerManager);
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    const result = await processManager.execCommand(
      containerId,
      ['node', '-e', "console.log('stdout_msg'); console.error('stderr_msg');"],
      {
        onStdout: (c) => stdoutChunks.push(c),
        onStderr: (c) => stderrChunks.push(c),
      }
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('stdout_msg\n');
    expect(result.stderr).toContain('stderr_msg\n');
    expect(stdoutChunks.join('')).toContain('stdout_msg\n');
    expect(stderrChunks.join('')).toContain('stderr_msg\n');
  });

  it('confirms a stop only if the command is really gone (BUG-044)', async ({ skip }) => {
    if (!isDockerAvailable || !containerId) {
      skipWithoutDocker(skip);
      return;
    }
    const manager = new ProcessManager(dockerManager);
    const container = dockerManager.getDockerInstance().getContainer(containerId);
    const start = async (script: string) => {
      const proc = await manager.spawnProcess(containerId!, ['sh', '-c', script]);
      await new Promise<void>((resolve) => {
        proc.onOutput(() => resolve());
      });
      return { proc, ended: proc.wait().catch((error) => error) };
    };
    const isRunning = async (marker: string) =>
      (await container.top()).Processes.some((line: string[]) => line.join(' ').includes(marker));

    const normal = await start('echo ready; while :; do sleep 0.2; done; : normal-one');
    expect(await normal.proc.kill()).toBe(true);
    expect(await normal.ended).toMatchObject({ code: 'KILLED' });
    expect(await isRunning('normal-one')).toBe(false);

    // It ignores this signal, so it goes on.
    const deaf = await start('trap "" TERM; echo ready; while :; do sleep 0.2; done; : deaf-one');
    expect(await deaf.proc.kill('SIGTERM')).toBe(false);
    expect(await deaf.ended).toMatchObject({ code: 'STOP_UNCONFIRMED' });
    expect(deaf.proc.status).toBe('unconfirmed');
    expect(await isRunning('deaf-one')).toBe(true);

    // Docker refuses to send anything to a paused sandbox.
    const paused = await start('echo ready; while :; do sleep 0.2; done; : paused-one');
    await container.pause();
    try {
      expect(await paused.proc.kill()).toBe(false);
      expect(await paused.ended).toMatchObject({ code: 'STOP_UNCONFIRMED' });
    } finally {
      await container.unpause();
    }
    expect(await isRunning('paused-one')).toBe(true);
  }, 30_000);

  it('TEST-RUN-002 (RT-04): execution timeout & forced SIGKILL cleanup triggers within < 1500ms and kills process tree', async ({
    skip,
  }) => {
    if (!isDockerAvailable || !containerId) {
      skipWithoutDocker(skip);
      return;
    }

    const processManager = new ProcessManager(dockerManager);
    const startTime = Date.now();
    let error: any = null;

    try {
      // A child and a grandchild, as `npm test` has them.
      const tree = '(sleep 300; true) & sh -c "sleep 301; true"; true';
      await processManager.execCommand(containerId, ['sh', '-c', tree], {
        timeoutMs: 1000,
      });
    } catch (err) {
      error = err;
    }

    const duration = Date.now() - startTime;
    expect(error).toBeDefined();
    expect(error.code).toBe('TIMEOUT');
    expect(duration).toBeGreaterThanOrEqual(950);
    expect(duration).toBeLessThan(1500);

    // The default image has no `ps`, so the processes are read from the kernel.
    const { stdout: left } = await dockerManager.execCommand(containerId, [
      '/bin/sh',
      '-c',
      "cat /proc/[0-9]*/cmdline | tr '\\0' ' '",
    ]);
    expect(left).toContain('sleep infinity');
    expect(left).not.toMatch(/sleep 30[01]/);
  });
});
