import Docker from 'dockerode';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { currentAccount, projectUser } from './hostAccount.js';

export interface CreateContainerOptions {
  workspaceId: string;
  hostPath?: string;
  image?: string;
  containerName?: string;
  env?: Record<string, string>;
}

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export const DEFAULT_SANDBOX_IMAGE = 'node:22-bookworm-slim';

/** Includes the working copy, which is in memory. */
export const SNAPSHOT_MEMORY_MB = 1024;

export function resolveSandboxImage(explicitImage?: string): string {
  return (
    explicitImage?.trim() ||
    (typeof process !== 'undefined' ? process.env.SANDBOX_DOCKER_IMAGE?.trim() : undefined) ||
    DEFAULT_SANDBOX_IMAGE
  );
}

/** An account that owns nothing on this computer. The agent's commands always run as this user. */
const SANDBOX_USER = '10001';

/** What every sandbox has in common. It has no network, no rights and limited resources. */
const RESTRICTED = {
  Cmd: ['sleep', 'infinity'],
  User: SANDBOX_USER,
  WorkingDir: '/workspace',
  NetworkDisabled: true,
  HostConfig: {
    NetworkMode: 'none',
    Init: true,
    NanoCpus: 2 * 1e9, // 2 CPUs
    Memory: SNAPSHOT_MEMORY_MB * 1024 * 1024,
    MemorySwap: SNAPSHOT_MEMORY_MB * 1024 * 1024, // No extra swap
    PidsLimit: 256,
    CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges:true'],
    Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=256m' },
  },
} satisfies Docker.ContainerCreateOptions;

/** The person was told these facts, so they are read back from Docker before anything runs. */
function assertSnapshotSandbox(info: Docker.ContainerInspectInfo, image: string): void {
  const { HostConfig: host, Mounts: mounts = [] } = info;
  const holds =
    info.Image === image &&
    info.Config.User === SANDBOX_USER &&
    host.NetworkMode === 'none' &&
    host.ReadonlyRootfs === true &&
    !host.Privileged &&
    !host.Devices?.length &&
    !host.CapAdd?.length &&
    host.CapDrop?.includes('ALL') &&
    host.SecurityOpt?.some((option: string) => option.startsWith('no-new-privileges')) &&
    host.Memory === RESTRICTED.HostConfig.Memory &&
    host.PidsLimit === RESTRICTED.HostConfig.PidsLimit &&
    mounts
      .filter(({ Type }) => (Type as string) !== 'tmpfs')
      .every(({ Destination, RW }) => Destination === '/snapshot' && RW === false);
  if (!holds) throw new Error('Docker did not apply the limits of the sandbox');
}

/**
 * The `.git` of a project, which the host also uses. A link is refused, because Docker would mount
 * the folder that it leads to.
 */
async function gitMetadataOf(hostPath: string): Promise<string | null> {
  const metadata = path.join(hostPath, '.git');
  const stat = await fs.lstat(metadata).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  if (stat && !stat.isDirectory() && !stat.isFile())
    throw new Error('The .git of the project must be a folder or a file, not a link');
  return stat && metadata;
}

export class DockerManager {
  private docker: Docker;
  private workspaceContainers: Map<string, string> = new Map();
  /** Sandboxes that are being started, so that two commands at once share one. */
  private starting = new Map<string, Promise<string>>();
  /** Containers that started before their project had a `.git`, so they can write to it. */
  private withoutGitProtection = new Set<string>();

  constructor(
    dockerOptions?: Docker.DockerOptions,
    private readonly account = currentAccount()
  ) {
    this.docker = new Docker(dockerOptions);
  }

  public getDockerInstance(): Docker {
    return this.docker;
  }

  public createContainer(options: CreateContainerOptions): Promise<string> {
    return this.createFor(SANDBOX_USER, options);
  }

  private async createFor(user: string, options: CreateContainerOptions): Promise<string> {
    const { workspaceId, hostPath, image, containerName, env } = options;
    const resolvedImage = resolveSandboxImage(image);

    if (hostPath && hostPath.includes('docker.sock')) {
      throw new Error('Mounting docker.sock inside sandbox container is strictly prohibited');
    }

    const binds: string[] = [];
    if (hostPath) {
      binds.push(`${hostPath}:/workspace:rw`);
    }
    const gitMetadata = hostPath ? await gitMetadataOf(hostPath) : null;
    // Code in the sandbox must not choose the settings and hooks of Git on the host.
    if (gitMetadata) binds.push(`${gitMetadata}:/workspace/.git:ro`);

    const envArray: string[] = [
      `WORKSPACE_ID=${workspaceId}`,
      `NODE_ENV=development`,
      ...(env ? Object.entries(env).map(([k, v]) => `${k}=${v}`) : []),
    ];

    const containerOptions: Docker.ContainerCreateOptions = {
      ...RESTRICTED,
      User: user,
      Image: resolvedImage,
      name: containerName || `covibe-sandbox-${workspaceId}-${Date.now()}`,
      Env: envArray,
      HostConfig: { ...RESTRICTED.HostConfig, Binds: binds },
    };

    const container = await this.docker.createContainer(containerOptions);
    if (hostPath && !gitMetadata) this.withoutGitProtection.add(container.id);
    return container.id;
  }

  /** The exact image that a new sandbox would use now. Throws if Docker or the image is missing. */
  public async sandboxImageId(): Promise<string> {
    return (await this.docker.getImage(resolveSandboxImage()).inspect()).Id;
  }

  /**
   * A new, running sandbox for one approved command. The snapshot is read-only, and the command
   * works on a copy in memory, so the sandbox can write nothing on this computer.
   */
  public async createSnapshotSandbox(options: {
    key: string;
    snapshot: string;
    image: string;
  }): Promise<string> {
    const container = await this.docker.createContainer({
      ...RESTRICTED,
      Image: options.image,
      name: `covibe-sandbox-${options.key}-${randomUUID()}`,
      Env: ['NODE_ENV=development', 'HOME=/tmp'],
      HostConfig: {
        ...RESTRICTED.HostConfig,
        ReadonlyRootfs: true,
        Binds: [`${options.snapshot}:/snapshot:ro`],
        Tmpfs: {
          '/tmp': 'rw,noexec,nosuid,nodev,size=256m',
          '/workspace': 'rw,exec,nosuid,nodev,size=512m,mode=1777',
        },
      },
    });
    try {
      await container.start();
      assertSnapshotSandbox(await container.inspect(), options.image);
      const copy = await this.execCommand(container.id, ['cp', '-RP', '/snapshot/.', '/workspace']);
      if (copy.exitCode !== 0) throw new Error(`The project was not copied: ${copy.stderr}`);
      return container.id;
    } catch (error) {
      await this.removeContainer(container.id);
      throw error;
    }
  }

  /**
   * Removes the sandbox of a project that got a `.git` after the sandbox started. Call this before
   * Git runs on the host, because that sandbox could change the settings in the meantime.
   */
  public async protectGitMetadata(workspaceId: string, hostPath: string): Promise<void> {
    const id = this.workspaceContainers.get(workspaceId);
    if (!id || !this.withoutGitProtection.has(id) || !(await gitMetadataOf(hostPath))) return;
    await this.removeContainer(id);
  }

  /**
   * Stops unless the sandbox runs as this user and sees the real owner of the project. Docker can
   * translate users in ways that its description does not tell.
   */
  private async assertProjectUser(id: string, user: string, hostPath: string): Promise<void> {
    const { uid, gid } = await fs.stat(hostPath);
    const seen = await this.execCommand(
      id,
      ['sh', '-c', 'echo "$(id -u):$(id -g) $(stat -c %u:%g /workspace)"'],
      { timeoutMs: 15_000 }
    );
    if (seen.exitCode !== 0 || seen.stdout.trim() !== `${user} ${uid}:${gid}`)
      throw new Error(
        'This Docker engine shows the files of your project with another owner, so terminals and tests cannot use them safely. Use a Docker engine that runs directly on this computer, without rootless mode or user namespaces.'
      );
  }

  /**
   * The sandbox for terminals and tests that a person starts. It is the only one that can change
   * the project, so the agent must never get it. See `createSnapshotSandbox`.
   */
  public ensureWorkspaceContainer(workspaceId: string, hostPath?: string): Promise<string> {
    const pending = this.starting.get(workspaceId);
    if (pending) return pending;
    const started = this.startWorkspaceContainer(workspaceId, hostPath).finally(() =>
      this.starting.delete(workspaceId)
    );
    this.starting.set(workspaceId, started);
    return started;
  }

  /** For the end of the runtime. Nothing else would remove these sandboxes. */
  public async removeStartedContainers(): Promise<void> {
    await Promise.allSettled(this.starting.values());
    await Promise.allSettled(
      [...this.workspaceContainers.values()].map((id) => this.removeContainer(id))
    );
  }

  /** Sandboxes for terminals of this project that a runtime left behind when it was ended. */
  private async removeLeftovers(workspaceId: string): Promise<void> {
    const prefix = `covibe-sandbox-${workspaceId}-`;
    const found = await this.docker.listContainers({ all: true, filters: { name: [prefix] } });
    for (const { Id, Names } of found)
      if (Names.some((name) => name.startsWith(`/${prefix}`) && /-\d+$/.test(name)))
        await this.removeContainer(Id);
  }

  private async startWorkspaceContainer(workspaceId: string, hostPath?: string): Promise<string> {
    if (hostPath) await this.protectGitMetadata(workspaceId, hostPath);
    const existingId = this.workspaceContainers.get(workspaceId);
    if (existingId) {
      try {
        const info = await this.inspectContainer(existingId);
        if (!info.State?.Running) {
          await this.startContainer(existingId);
        }
        return existingId;
      } catch {
        this.workspaceContainers.delete(workspaceId);
      }
    } else {
      // Only tidying up, so a failure must not stop the command.
      await this.removeLeftovers(workspaceId).catch(() => {});
    }

    const user = hostPath ? await projectUser(this.account, () => this.docker.info()) : null;
    const containerId = await this.createFor(user ?? SANDBOX_USER, { workspaceId, hostPath });
    try {
      await this.startContainer(containerId);
      if (user) await this.assertProjectUser(containerId, user, hostPath!);
    } catch (error) {
      await this.removeContainer(containerId);
      throw error;
    }
    this.workspaceContainers.set(workspaceId, containerId);
    return containerId;
  }

  public async startContainer(containerId: string): Promise<void> {
    const container = this.docker.getContainer(containerId);
    await container.start();
  }

  public async stopContainer(containerId: string, timeoutSec: number = 10): Promise<void> {
    const container = this.docker.getContainer(containerId);
    try {
      await container.stop({ t: timeoutSec });
    } catch (err: any) {
      if (err?.statusCode !== 304 && err?.statusCode !== 404) {
        throw err;
      }
    }
  }

  public async removeContainer(containerId: string, force: boolean = true): Promise<void> {
    const container = this.docker.getContainer(containerId);
    try {
      await container.remove({ force, v: true });
    } catch (err: any) {
      if (err?.statusCode !== 404) {
        throw err;
      }
    }
    this.withoutGitProtection.delete(containerId);
    for (const [workspaceId, id] of this.workspaceContainers) {
      if (id === containerId) this.workspaceContainers.delete(workspaceId);
    }
  }

  /** Removes every sandbox made for this key, including those of an earlier runtime process. */
  public async removeWorkspaceContainers(workspaceId: string): Promise<void> {
    const prefix = `covibe-sandbox-${workspaceId}-`;
    const found = await this.docker.listContainers({ all: true, filters: { name: [prefix] } });
    for (const { Id, Names } of found)
      if (Names.some((name) => name.startsWith(`/${prefix}`))) await this.removeContainer(Id);
  }

  public async inspectContainer(containerId: string): Promise<Docker.ContainerInspectInfo> {
    const container = this.docker.getContainer(containerId);
    return await container.inspect();
  }

  public async execCommand(
    containerId: string,
    cmd: string[],
    opts?: ExecOptions
  ): Promise<ExecResult> {
    const container = this.docker.getContainer(containerId);
    const timeoutMs = opts?.timeoutMs || 60000;

    const exec = await container.exec({
      Cmd: cmd,
      AttachStdout: true,
      AttachStderr: true,
      WorkingDir: opts?.cwd || '/workspace',
      Env: opts?.env ? Object.entries(opts.env).map(([k, v]) => `${k}=${v}`) : undefined,
    });

    const stream = (await exec.start({
      hijack: true,
      stdin: false,
    })) as unknown as NodeJS.ReadableStream;

    return new Promise<ExecResult>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let timer: NodeJS.Timeout | null = null;
      let completed = false;

      const stdoutStream = new PassThrough();
      const stderrStream = new PassThrough();

      stdoutStream.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk;
      });

      stderrStream.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });

      this.docker.modem.demuxStream(stream, stdoutStream, stderrStream);

      const cleanup = () => {
        if (timer) clearTimeout(timer);
      };

      timer = setTimeout(() => {
        if (!completed) {
          completed = true;
          try {
            (stream as unknown as { destroy?: () => void }).destroy?.();
          } catch (err) {
            void err;
          }
          reject(new Error(`Command execution timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      stream.on('end', async () => {
        if (completed) return;
        completed = true;
        cleanup();
        try {
          const inspectData = await exec.inspect();
          resolve({
            stdout,
            stderr,
            exitCode: inspectData.ExitCode ?? 0,
          });
        } catch (err) {
          reject(err);
        }
      });

      stream.on('error', (err: Error) => {
        if (completed) return;
        completed = true;
        cleanup();
        reject(err);
      });
    });
  }
}
