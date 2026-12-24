import Docker from 'dockerode';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { DockerManager } from '../docker/DockerManager.js';
import { StreamBuffer } from './streamBuffer.js';
import type { TerminalOutputPayload, WsEnvelope } from '@co-vibe/protocol';

export interface ProcessExecOptions {
  containerId?: string;
  processId?: string;
  workspaceId?: string;
  clientId?: string;
  cwd?: string;
  env?: Record<string, string>;
  /** Timeout in milliseconds (default: 60,000 ms mandatory default) */
  timeoutMs?: number;
  /** Wrap with /bin/sh PID tracker for robust tree killing (default: true) */
  wrapCommand?: boolean;
  /** Attach container exec stdin stream for interactive input (default: false) */
  attachStdin?: boolean;
  /** Max bytes allowed per minute on stdout/stderr (default: 1 MiB) */
  maxBytesPerMinute?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onOutput?: (payload: TerminalOutputPayload) => void;
  onEnvelope?: (envelope: WsEnvelope<TerminalOutputPayload>) => void;
}

export interface ProcessExecResult {
  processId: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ManagedProcess {
  processId: string;
  workspaceId?: string;
  containerId: string;
  command: string[];
  startTime: number;
  status: 'running' | 'completed' | 'failed' | 'killed' | 'timed_out';
  exitCode: number | null;
  kill: (signal?: string) => Promise<void>;
  wait: () => Promise<ProcessExecResult>;
  onOutput: (listener: (stream: 'stdout' | 'stderr', chunk: string) => void) => () => void;
  sendInput?: (input: string) => boolean;
}

export interface IProcessManager {
  spawnProcess(
    containerId: string,
    command: string[],
    opts?: ProcessExecOptions
  ): Promise<ManagedProcess>;
  killProcess(processId: string, signal?: string): Promise<void>;
  writeStdin?(processId: string, input: string): boolean;
  streamLogs(
    processId: string,
    onLine: (stream: 'stdout' | 'stderr', chunk: string) => void
  ): () => void;
}

interface InternalProcessRecord extends ManagedProcess {
  stream?: NodeJS.ReadableStream;
  timer?: NodeJS.Timeout | null;
  finish: (result: ProcessExecResult | Error) => void;
  listeners: Set<(stream: 'stdout' | 'stderr', chunk: string) => void>;
  stdoutBuffer: StreamBuffer;
  stderrBuffer: StreamBuffer;
}

/** A Docker that does not answer must not keep the caller waiting. */
const KILL_WAIT_MS = 5_000;

export class ProcessManager implements IProcessManager {
  private docker: Docker;
  private dockerManager?: DockerManager;
  private activeProcesses: Map<string, InternalProcessRecord> = new Map();

  constructor(dockerOrManager?: Docker | DockerManager | any) {
    if (dockerOrManager) {
      if (typeof (dockerOrManager as DockerManager).getDockerInstance === 'function') {
        this.dockerManager = dockerOrManager as DockerManager;
        this.docker = (dockerOrManager as DockerManager).getDockerInstance();
      } else {
        this.docker = dockerOrManager as Docker;
      }
    } else {
      this.dockerManager = new DockerManager();
      this.docker = this.dockerManager.getDockerInstance();
    }
  }

  public getDockerInstance(): Docker {
    return this.docker;
  }

  public getActiveProcesses(): ManagedProcess[] {
    return Array.from(this.activeProcesses.values());
  }

  public getProcess(processId: string): ManagedProcess | undefined {
    return this.activeProcesses.get(processId);
  }

  public async spawnProcess(
    containerId: string,
    command: string[],
    opts?: ProcessExecOptions
  ): Promise<ManagedProcess> {
    if (!containerId) {
      throw new Error('Container ID is required to spawn process');
    }
    if (!command || command.length === 0) {
      throw new Error('Command cannot be empty');
    }

    const processId = opts?.processId || randomUUID();
    const timeoutMs = opts?.timeoutMs ?? 60000;
    const pidFile = `/tmp/covibe-${processId}.pid`;
    const wrap = opts?.wrapCommand ?? true;

    // Use PID recording wrapper to accurately track the spawned process & enable process-tree killing
    const finalCmd = wrap
      ? ['/bin/sh', '-c', 'echo $$ > "$1" && shift && exec "$@"', '--', pidFile, ...command]
      : command;

    const listeners = new Set<(stream: 'stdout' | 'stderr', chunk: string) => void>();

    const emitToListeners = (stream: 'stdout' | 'stderr', chunk: string) => {
      listeners.forEach((listener) => {
        try {
          listener(stream, chunk);
        } catch (_err) {
          // Ignore listener error
        }
      });
    };

    const stdoutBuffer = new StreamBuffer({
      processId,
      stream: 'stdout',
      workspaceId: opts?.workspaceId,
      clientId: opts?.clientId,
      maxBytesPerMinute: opts?.maxBytesPerMinute,
      onChunk: (chunk) => {
        opts?.onStdout?.(chunk);
        emitToListeners('stdout', chunk);
      },
      onPayload: opts?.onOutput,
      onEnvelope: opts?.onEnvelope,
    });

    const stderrBuffer = new StreamBuffer({
      processId,
      stream: 'stderr',
      workspaceId: opts?.workspaceId,
      clientId: opts?.clientId,
      maxBytesPerMinute: opts?.maxBytesPerMinute,
      onChunk: (chunk) => {
        opts?.onStderr?.(chunk);
        emitToListeners('stderr', chunk);
      },
      onPayload: opts?.onOutput,
      onEnvelope: opts?.onEnvelope,
    });

    let resolveWait!: (result: ProcessExecResult) => void;
    let rejectWait!: (err: Error) => void;
    const waitPromise = new Promise<ProcessExecResult>((resolve, reject) => {
      resolveWait = resolve;
      rejectWait = reject;
    });

    let isCompleted = false;

    const internalRecord: InternalProcessRecord = {
      processId,
      workspaceId: opts?.workspaceId,
      containerId,
      command,
      startTime: Date.now(),
      status: 'running',
      exitCode: null,
      listeners,
      stdoutBuffer,
      stderrBuffer,
      finish: (result: ProcessExecResult | Error) => {
        if (isCompleted) return;
        isCompleted = true;

        if (internalRecord.timer) {
          clearTimeout(internalRecord.timer);
          internalRecord.timer = null;
        }

        stdoutBuffer.end();
        stderrBuffer.end();
        this.activeProcesses.delete(processId);

        if (result instanceof Error) {
          rejectWait(result);
        } else {
          internalRecord.exitCode = result.exitCode;
          resolveWait(result);
        }
      },
      kill: async (signal: string = 'SIGKILL') => {
        if (isCompleted) return;
        internalRecord.status = 'killed';
        await this.killProcessTree(containerId, processId, signal);
        try {
          (internalRecord.stream as unknown as { destroy?: () => void })?.destroy?.();
        } catch (_e) {
          // Ignore stream destroy error
        }
        const killedError = new Error(`Process ${processId} was killed with ${signal}`);
        (killedError as unknown as { code: string }).code = 'KILLED';
        internalRecord.finish(killedError);
      },
      wait: () => waitPromise,
      onOutput: (listener: (stream: 'stdout' | 'stderr', chunk: string) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      sendInput: (input: string) => {
        if (isCompleted || !opts?.attachStdin) return false;
        const writable = internalRecord.stream as unknown as NodeJS.WritableStream & {
          destroyed?: boolean;
          writableEnded?: boolean;
        };
        if (
          !writable ||
          typeof writable.write !== 'function' ||
          writable.destroyed ||
          writable.writableEnded
        ) {
          return false;
        }
        const payload = input.endsWith('\n') ? input : `${input}\n`;
        writable.write(payload);
        return true;
      },
    };

    this.activeProcesses.set(processId, internalRecord);

    const container = this.docker.getContainer(containerId);
    let exec: Docker.Exec;
    try {
      exec = await container.exec({
        Cmd: finalCmd,
        AttachStdin: Boolean(opts?.attachStdin),
        AttachStdout: true,
        AttachStderr: true,
        WorkingDir: opts?.cwd || '/workspace',
        Env: opts?.env ? Object.entries(opts.env).map(([k, v]) => `${k}=${v}`) : undefined,
      });
    } catch (err) {
      this.activeProcesses.delete(processId);
      throw err;
    }

    let stream: NodeJS.ReadableStream;
    try {
      stream = (await exec.start({
        hijack: true,
        stdin: Boolean(opts?.attachStdin),
      })) as unknown as NodeJS.ReadableStream;
      internalRecord.stream = stream;
    } catch (err) {
      this.activeProcesses.delete(processId);
      throw err;
    }

    const stdoutPass = new PassThrough();
    const stderrPass = new PassThrough();

    stdoutPass.on('data', (chunk: Buffer) => {
      stdoutBuffer.write(chunk);
    });

    stderrPass.on('data', (chunk: Buffer) => {
      stderrBuffer.write(chunk);
    });

    this.docker.modem.demuxStream(stream, stdoutPass, stderrPass);

    // Enforce execution timeout (mandatory default 60s)
    if (timeoutMs > 0) {
      internalRecord.timer = setTimeout(async () => {
        if (isCompleted) return;
        internalRecord.status = 'timed_out';
        try {
          await this.killProcessTree(containerId, processId, 'SIGKILL');
        } catch (_e) {
          // Ignore kill error
        }
        try {
          (stream as unknown as { destroy?: () => void })?.destroy?.();
        } catch (_e) {
          // Ignore stream destroy error
        }
        const timeoutError = new Error(`Command execution timed out after ${timeoutMs}ms`);
        (timeoutError as unknown as { code: string }).code = 'TIMEOUT';
        internalRecord.finish(timeoutError);
      }, timeoutMs);
    }

    // Stopping a command also ends its output, often before Docker confirms the signal. Only the
    // stop may then say how the command ended.
    const wasStopped = () => ['killed', 'timed_out'].includes(internalRecord.status);

    stream.on('end', async () => {
      if (isCompleted || wasStopped()) return;
      internalRecord.status = 'completed';

      // Best effort removal of pidfile
      this.cleanupPidFile(containerId, processId).catch((_err) => {
        void _err;
      });

      // The output also ends when Docker or the container goes away. That is no success.
      const exitCode = await exec.inspect().then(
        (data) => data.ExitCode,
        () => null
      );
      if (typeof exitCode !== 'number') {
        internalRecord.status = 'failed';
        internalRecord.finish(
          Object.assign(new Error('The command ended without an exit code'), { code: 'NO_RESULT' })
        );
        return;
      }

      internalRecord.finish({
        processId,
        stdout: stdoutBuffer.getBufferedContent(),
        stderr: stderrBuffer.getBufferedContent(),
        exitCode,
      });
    });

    stream.on('error', (err: Error) => {
      if (isCompleted || wasStopped()) return;
      internalRecord.status = 'failed';
      internalRecord.finish(err);
    });

    return internalRecord;
  }

  public async execCommand(
    containerIdOrCmd: string | string[],
    cmdOrOpts?: string[] | ProcessExecOptions,
    maybeOpts?: ProcessExecOptions
  ): Promise<ProcessExecResult> {
    let containerId: string;
    let command: string[];
    let opts: ProcessExecOptions | undefined;

    if (typeof containerIdOrCmd === 'string') {
      containerId = containerIdOrCmd;
      command = (cmdOrOpts as string[]) || [];
      opts = maybeOpts;
    } else {
      command = containerIdOrCmd;
      opts = cmdOrOpts as ProcessExecOptions | undefined;
      containerId = opts?.containerId || '';
    }

    if (!containerId) {
      throw new Error('Container ID is required to execute command');
    }

    const proc = await this.spawnProcess(containerId, command, opts);
    return await proc.wait();
  }

  public async killProcess(processId: string, signal: string = 'SIGKILL'): Promise<void> {
    const proc = this.activeProcesses.get(processId);
    if (!proc) {
      return;
    }
    await proc.kill(signal);
  }

  public writeStdin(processId: string, input: string): boolean {
    const proc = this.activeProcesses.get(processId);
    if (!proc || !proc.sendInput) {
      return false;
    }
    return proc.sendInput(input);
  }

  public streamLogs(
    processId: string,
    onLine: (stream: 'stdout' | 'stderr', chunk: string) => void
  ): () => void {
    const proc = this.activeProcesses.get(processId);
    if (!proc) {
      throw new Error(`Process with ID ${processId} not found or has finished`);
    }
    return proc.onOutput(onLine);
  }

  private async killProcessTree(
    containerId: string,
    processId: string,
    signal: string
  ): Promise<void> {
    const pidFile = `/tmp/covibe-${processId}.pid`;
    const sigNum = signal === 'SIGKILL' || signal === '9' ? '9' : signal.replace(/^SIG/, '');

    // Each process is stopped before its children are listed, so it can start no other one. Only
    // /proc is used, because the default image has neither `ps` nor `pkill`.
    const script = `
      tree() {
        kill -STOP "$1" 2>/dev/null
        echo "$1"
        for child in $(grep -l "^PPid:[[:space:]]*$1$" /proc/[0-9]*/status 2>/dev/null | cut -d/ -f3); do
          tree "$child"
        done
      }
      PID=$(cat "${pidFile}" 2>/dev/null)
      if [ -n "$PID" ]; then
        ALL=$(tree "$PID")
        kill -${sigNum} $ALL 2>/dev/null
        kill -CONT $ALL 2>/dev/null
        rm -f "${pidFile}" 2>/dev/null
      fi
    `;

    const send = async () => {
      const container = this.docker.getContainer(containerId);
      const killExec = await container.exec({
        Cmd: ['/bin/sh', '-c', script],
        AttachStdout: true,
        AttachStderr: true,
      });
      const stream = await killExec.start({ hijack: true, stdin: false });
      // The caller says that the command has stopped, so this waits until the signals were sent.
      await new Promise<void>((resolve) => {
        if (!stream) return resolve();
        for (const event of ['end', 'close', 'error']) stream.once(event, () => resolve());
        stream.resume();
      });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, KILL_WAIT_MS)));
      await Promise.race([send(), limit]);
    } catch (_e) {
      // Best-effort cleanup inside container
    } finally {
      clearTimeout(timer);
    }
  }

  private async cleanupPidFile(containerId: string, processId: string): Promise<void> {
    const pidFile = `/tmp/covibe-${processId}.pid`;
    try {
      const container = this.docker.getContainer(containerId);
      const rmExec = await container.exec({
        Cmd: ['rm', '-f', pidFile],
        AttachStdout: false,
        AttachStderr: false,
      });
      await rmExec.start({ hijack: false, stdin: false });
    } catch (_e) {
      // Best effort cleanup
    }
  }
}
