import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DockerManager,
  DEFAULT_SANDBOX_IMAGE,
  resolveSandboxImage,
} from '../src/docker/DockerManager.js';
import { skipWithoutDocker } from './helpers/docker.js';

describe('DockerManager Unit & Integration Tests', () => {
  let dockerManager: DockerManager;
  let isDockerAvailable = false;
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
    } catch (err) {
      void err;
      isDockerAvailable = false;
    }
  }, 30000);

  describe('Security & Configuration Validation', () => {
    afterEach(() => {
      delete process.env.SANDBOX_DOCKER_IMAGE;
      vi.restoreAllMocks();
    });

    it('uses SANDBOX_DOCKER_IMAGE when set and falls back to DEFAULT_SANDBOX_IMAGE', async () => {
      const manager = new DockerManager();
      const dockerInstance = manager.getDockerInstance() as unknown as {
        createContainer: (opts: any) => Promise<{ id: string }>;
      };
      const capturedImages: string[] = [];
      vi.spyOn(dockerInstance, 'createContainer').mockImplementation(async (opts: any) => {
        capturedImages.push(opts.Image);
        return { id: 'mock-id' };
      });

      delete process.env.SANDBOX_DOCKER_IMAGE;
      await manager.createContainer({ workspaceId: 'ws-default' });

      process.env.SANDBOX_DOCKER_IMAGE = 'co-vibe-sandbox';
      await manager.createContainer({ workspaceId: 'ws-env' });
      await manager.createContainer({ workspaceId: 'ws-explicit', image: 'custom-image:1.0' });

      expect(capturedImages).toEqual([
        DEFAULT_SANDBOX_IMAGE,
        'co-vibe-sandbox',
        'custom-image:1.0',
      ]);
    });

    it('RT-03: throws an error if hostPath attempts to mount docker.sock', async ({ skip }) => {
      await expect(
        dockerManager.createContainer({
          workspaceId: 'test-security',
          hostPath: '/var/run/docker.sock',
        })
      ).rejects.toThrow('Mounting docker.sock inside sandbox container is strictly prohibited');
    });

    it('should initialize DockerManager instance cleanly', () => {
      expect(dockerManager).toBeDefined();
      expect(dockerManager.getDockerInstance()).toBeDefined();
    });

    it('RT-02 & RT-03: enforces --network=none, CapDrop ALL, no-new-privileges, Init, UID 10001, and no docker.sock bind on container creation', async () => {
      const manager = new DockerManager(undefined, { platform: 'win32', root: false });
      const dockerInstance = manager.getDockerInstance() as unknown as {
        createContainer: (opts: any) => Promise<{ id: string }>;
        getContainer: (id: string) => {
          start: () => Promise<void>;
          inspect: () => Promise<any>;
        };
      };

      let capturedOptions: any = null;
      const createSpy = vi
        .spyOn(dockerInstance, 'createContainer')
        .mockImplementation(async (opts: any) => {
          capturedOptions = opts;
          return { id: 'mock-container-123' } as any;
        });
      const startMock = vi.fn().mockResolvedValue(undefined);
      const inspectMock = vi.fn().mockResolvedValue({ State: { Running: true } });
      vi.spyOn(dockerInstance, 'getContainer').mockReturnValue({
        start: startMock,
        inspect: inspectMock,
      } as any);

      const containerId = await manager.ensureWorkspaceContainer('ws-isolated', '/tmp/ws-isolated');
      expect(containerId).toBe('mock-container-123');
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(startMock).toHaveBeenCalledTimes(1);

      expect(capturedOptions).toMatchObject({
        User: '10001',
        WorkingDir: '/workspace',
        NetworkDisabled: true,
        HostConfig: expect.objectContaining({
          NetworkMode: 'none',
          Init: true,
          NanoCpus: 2 * 1e9,
          Memory: 1024 * 1024 * 1024,
          PidsLimit: 256,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges:true'],
          Binds: ['/tmp/ws-isolated:/workspace:rw'],
        }),
      });
      expect(capturedOptions.HostConfig.Binds.some((b: string) => b.includes('docker.sock'))).toBe(
        false
      );

      // Second call reuses the running workspace container without recreating it
      const reusedId = await manager.ensureWorkspaceContainer('ws-isolated', '/tmp/ws-isolated');
      expect(reusedId).toBe('mock-container-123');
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(inspectMock).toHaveBeenCalledTimes(1);
    });

    describe('sandboxes for terminals (BUG-069)', () => {
      const id = '018d82aa-a302-7040-93ab-85393eff5e5c';
      const setup = (left: Array<{ Id: string; Names: string[] }> = []) => {
        const manager = new DockerManager(undefined, { platform: 'win32', root: false });
        const instance = manager.getDockerInstance() as any;
        const removed: string[] = [];
        let made = 0;
        vi.spyOn(instance, 'listContainers').mockImplementation(async () => left);
        vi.spyOn(instance, 'createContainer').mockImplementation(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return { id: `c${++made}` };
        });
        vi.spyOn(instance, 'getContainer').mockImplementation((container: any) => ({
          start: async () => {},
          inspect: async () => ({ State: { Running: true } }),
          remove: async () => void removed.push(container),
        }));
        return { manager, removed, made: () => made };
      };

      it('two first commands share one, and it goes with the runtime', async () => {
        const { manager, removed, made } = setup();
        const both = await Promise.all([1, 2].map(() => manager.ensureWorkspaceContainer(id)));
        expect(both).toEqual(['c1', 'c1']);
        expect(made()).toBe(1);
        await manager.removeStartedContainers();
        expect(removed).toEqual(['c1']);
      });

      it('removes only what an earlier runtime left for the same project', async () => {
        const { manager, removed } = setup([
          { Id: 'old', Names: [`/covibe-sandbox-${id}-1766800000000`] },
          { Id: 'other', Names: [`/my-covibe-sandbox-${id}-1766800000000`] },
          {
            Id: 'agent',
            Names: [`/covibe-sandbox-${id}-key-018d82aa-a302-7040-93ab-85393eff5e5c`],
          },
        ]);
        await manager.ensureWorkspaceContainer(id);
        await manager.ensureWorkspaceContainer(id);
        expect(removed).toEqual(['old']);
      });
    });

    describe('Git metadata of the project', () => {
      let root: string;
      let removed: string[];
      const setup = () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-docker-'));
        removed = [];
        const manager = new DockerManager(undefined, { platform: 'win32', root: false });
        const binds: string[][] = [];
        const instance = manager.getDockerInstance() as unknown as {
          createContainer: (opts: any) => Promise<{ id: string }>;
          getContainer: (id: string) => any;
        };
        vi.spyOn(instance, 'createContainer').mockImplementation(async (opts: any) => {
          binds.push(opts.HostConfig.Binds);
          return { id: `c${binds.length}` };
        });
        vi.spyOn(instance, 'getContainer').mockImplementation((id: string) => ({
          start: async () => {},
          inspect: async () => ({ State: { Running: true } }),
          remove: async () => void removed.push(id),
        }));
        return { manager, binds };
      };
      afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

      it.each([
        ['folder', () => fs.mkdirSync(path.join(root, '.git'))],
        ['pointer file', () => fs.writeFileSync(path.join(root, '.git'), 'gitdir: x\n')],
      ])('is read-only in the sandbox when it is a %s', async (_name, create) => {
        const { manager, binds } = setup();
        create();
        await manager.ensureWorkspaceContainer('ws', root);
        expect(binds).toEqual([
          [`${root}:/workspace:rw`, `${path.join(root, '.git')}:/workspace/.git:ro`],
        ]);
      });

      it('is never mounted through a link', async () => {
        const { manager, binds } = setup();
        fs.mkdirSync(path.join(root, 'elsewhere'));
        fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, '.git'), 'junction');
        await expect(manager.ensureWorkspaceContainer('ws', root)).rejects.toThrow('not a link');
        expect(binds).toEqual([]);
      });

      it('replaces a sandbox that started before the project had it', async () => {
        const { manager, binds } = setup();
        expect(await manager.ensureWorkspaceContainer('ws', root)).toBe('c1');
        await manager.protectGitMetadata('ws', root);
        expect(removed).toEqual([]);
        fs.mkdirSync(path.join(root, '.git'));
        await manager.protectGitMetadata('ws', root);
        expect(removed).toEqual(['c1']);
        expect(await manager.ensureWorkspaceContainer('ws', root)).toBe('c2');
        expect(binds[1]).toHaveLength(2);
        await manager.protectGitMetadata('ws', root);
        expect(removed).toEqual(['c1']);
      });
    });
  });

  describe('Container Lifecycle & Execution (Live Docker Integration)', () => {
    let containerId: string | null = null;

    afterAll(async () => {
      if (containerId && isDockerAvailable) {
        try {
          await dockerManager.stopContainer(containerId, 1);
          await dockerManager.removeContainer(containerId, true);
        } catch (err) {
          void err;
        }
      }
    });

    it('RT-02 & RT-03: spawns sandbox container with CapDrop ALL, no-new-privileges, UID 10001, --network=none, and inaccessible docker.sock', async ({
      skip,
    }) => {
      if (!isDockerAvailable) {
        skipWithoutDocker(skip);
        return;
      }

      // 1. Create Container
      containerId = await dockerManager.createContainer({
        workspaceId: 'test-ws-1',
        image: liveSandboxImage,
      });
      expect(containerId).toBeDefined();

      // 2. Start Container
      await dockerManager.startContainer(containerId);

      // 3. Inspect Container Security Config (RT-02)
      const info = await dockerManager.inspectContainer(containerId);
      expect(info.Config.User).toBe('10001');
      expect(info.HostConfig.NanoCpus ?? (info.HostConfig as any)?.NanoCPUs).toBe(2 * 1e9);
      expect(info.HostConfig.Memory).toBe(1024 * 1024 * 1024);
      expect(info.HostConfig.PidsLimit).toBe(256);
      expect(info.HostConfig.CapDrop).toContain('ALL');
      expect(info.HostConfig.SecurityOpt).toContain('no-new-privileges:true');
      expect(info.HostConfig.NetworkMode).toBe('none');
      expect(info.Config.NetworkDisabled).toBe(true);
      expect((info.HostConfig.Binds || []).some((b) => b.includes('docker.sock'))).toBe(false);

      // 4. Verify non-root UID 10001 inside container
      const uidRes = await dockerManager.execCommand(containerId, ['id', '-u']);
      expect(uidRes.exitCode).toBe(0);
      expect(uidRes.stdout.trim()).toBe('10001');

      // 5. Verify docker.sock is NOT accessible inside container (RT-03)
      const sockCheck = await dockerManager.execCommand(containerId, [
        'ls',
        '/var/run/docker.sock',
      ]);
      expect(sockCheck.exitCode).not.toBe(0);

      // 6. Tear down container
      await dockerManager.stopContainer(containerId, 1);
      await dockerManager.removeContainer(containerId, true);
      containerId = null;
    }, 30000);
  });
});
