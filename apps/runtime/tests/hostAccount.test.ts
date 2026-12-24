import { afterEach, describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DockerManager } from '../src/docker/DockerManager.js';
import { currentAccount, projectUser, type HostAccount } from '../src/docker/hostAccount.js';

/** BUG-043. Docker is not real here. `workspaceSandbox.test.ts` uses a real one. */
const person: HostAccount = { platform: 'linux', uid: 1000, gid: 1001, root: false };
/** What Docker 28 reports on Ubuntu. */
const usual = ['name=apparmor', 'name=seccomp,profile=builtin', 'name=cgroupns'];
const engine = (SecurityOptions?: string[] | null) => vi.fn(async () => ({ SecurityOptions }));

describe('projectUser', () => {
  it('is the account of the person on Linux', async () => {
    expect(await projectUser(person, engine(usual))).toBe('1000:1001');
    expect(await projectUser(person, engine(null))).toBe('1000:1001');
  });

  it.each(['win32', 'darwin'] as const)('is the usual sandbox user on %s', async (platform) => {
    const info = engine(usual);
    expect(await projectUser({ ...person, platform }, info)).toBeNull();
    expect(info).not.toHaveBeenCalled();
  });

  it.each([
    ['root', { uid: 0, gid: 0, root: true }],
    ['the group of root', { gid: 0, root: true }],
    ['root behind another effective user', { root: true }],
    ['an unknown account', { uid: undefined }],
  ])('refuses %s', async (_name, change) => {
    await expect(projectUser({ ...person, ...change }, engine(usual))).rejects.toThrow(
      'without sudo'
    );
  });

  it('refuses rootless Docker and user namespaces, each with its own advice', async () => {
    await expect(projectUser(person, engine([...usual, 'name=rootless']))).rejects.toThrow(
      'do not support rootless Docker'
    );
    await expect(projectUser(person, engine([...usual, 'name=userns']))).rejects.toThrow(
      'Turn off "userns-remap"'
    );
  });

  it('refuses when Docker does not describe itself', async () => {
    const info = vi.fn().mockRejectedValue(new Error('connect ENOENT /var/run/docker.sock'));
    await expect(projectUser(person, info)).rejects.toThrow('ENOENT');
  });

  it('knows the account of this process', () => {
    const { platform, uid, gid, root } = currentAccount();
    expect(platform).toBe(process.platform);
    expect([uid, gid]).toEqual([process.geteuid?.(), process.getegid?.()]);
    expect(root).toBe(uid === 0 || gid === 0);
  });
});

describe('the sandbox of a terminal on Linux', () => {
  let root: string;
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const setup = (account: HostAccount, security = usual, seen?: string) => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-account-'));
    fs.mkdirSync(path.join(root, '.git'));
    const { uid, gid } = fs.statSync(root);
    const manager = new DockerManager(undefined, account);
    const created: any[] = [];
    const removed: string[] = [];
    const docker = manager.getDockerInstance() as any;
    vi.spyOn(docker, 'info').mockResolvedValue({ SecurityOptions: security });
    vi.spyOn(docker, 'createContainer').mockImplementation(async (options: any) => {
      created.push(options);
      return { id: `c${created.length}` };
    });
    vi.spyOn(docker.modem, 'demuxStream').mockImplementation((stream: any, out: any) => {
      out.write(seen ?? `${account.uid}:${account.gid} ${uid}:${gid}\n`);
      setImmediate(() => stream.emit('end'));
    });
    vi.spyOn(docker, 'getContainer').mockImplementation((id: any) => ({
      start: async () => {},
      inspect: async () => ({ State: { Running: true } }),
      remove: async () => void removed.push(id),
      exec: async () => ({
        start: async () => new PassThrough(),
        inspect: async () => ({ ExitCode: 0 }),
      }),
    }));
    return { manager, created, removed };
  };

  it('runs as the person and keeps every other limit', async () => {
    const { manager, created } = setup(person);
    expect(await manager.ensureWorkspaceContainer('ws', root)).toBe('c1');
    expect(await manager.ensureWorkspaceContainer('ws', root)).toBe('c1');
    // The same call without a project shows what the limits are.
    await manager.createContainer({ workspaceId: 'ws' });
    const [terminal, usualSandbox] = created;
    expect(created).toHaveLength(2);
    expect(terminal.User).toBe('1000:1001');
    expect(usualSandbox.User).toBe('10001');
    const limits = ({ User, name, HostConfig: { Binds, ...host }, ...rest }: any) => {
      void [User, name, Binds];
      return { ...rest, host };
    };
    expect(limits(terminal)).toEqual(limits(usualSandbox));
    expect(terminal).toMatchObject({
      NetworkDisabled: true,
      HostConfig: {
        NetworkMode: 'none',
        CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges:true'],
        PidsLimit: 256,
        Binds: [`${root}:/workspace:rw`, `${path.join(root, '.git')}:/workspace/.git:ro`],
      },
    });
  });

  it.each<[string, HostAccount, string[]]>([
    ['root', { ...person, uid: 0, gid: 0, root: true }, usual],
    ['rootless Docker', person, [...usual, 'name=rootless']],
    ['user namespaces', person, [...usual, 'name=userns']],
  ])('starts nothing with %s', async (_name, account, security) => {
    const { manager, created } = setup(account, security);
    await expect(manager.ensureWorkspaceContainer('ws', root)).rejects.toThrow(
      'Terminals and tests do not'
    );
    expect(created).toEqual([]);
  });

  it.each([
    ['another owner of the project', '1000:1001 65534:65534\n'],
    ['another user', '0:0 1000:1001\n'],
    ['nothing', ''],
  ])('is removed, not used, if it shows %s', async (_name, seen) => {
    const { manager, removed } = setup(person, usual, seen);
    for (const id of ['c1', 'c2']) {
      await expect(manager.ensureWorkspaceContainer('ws', root)).rejects.toThrow('another owner');
      expect(removed.at(-1)).toBe(id);
    }
  });

  it('is not what an approved command of the agent gets', async () => {
    const { manager, created } = setup(person);
    // The fake container does not have the limits, so it is refused after it was requested.
    await expect(
      manager.createSnapshotSandbox({ key: 'k', snapshot: root, image: 'sha256:x' })
    ).rejects.toThrow();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      User: '10001',
      HostConfig: { ReadonlyRootfs: true, Binds: [`${root}:/snapshot:ro`] },
    });
  });
});
