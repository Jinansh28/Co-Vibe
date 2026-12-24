import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DockerManager } from '../src/docker/DockerManager.js';
import { ProcessManager } from '../src/process/ProcessManager.js';
import { fingerprintOf, takeSnapshot } from '../src/server/snapshots.js';
import { skipWithoutDocker } from './helpers/docker.js';

/**
 * Real containers, made as the runtime makes them for an approved command. It needs a running
 * Docker engine and a local image that has a shell. `SANDBOX_DOCKER_IMAGE` chooses the image.
 * Nothing is downloaded.
 */
describe('the sandbox of an approved command', { timeout: 60_000 }, () => {
  const docker = new DockerManager();
  const processes = new ProcessManager(docker);
  let image: string | undefined;
  let base: string | undefined;
  const containers: string[] = [];

  beforeAll(async () => {
    image = await docker.sandboxImageId().catch(() => undefined);
  }, 30_000);
  afterEach(async () => {
    for (const id of containers.splice(0)) await docker.removeContainer(id);
    if (base) fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });

  const start = async (files: Record<string, string> = { 'a.txt': 'original\n' }) => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-op-sandbox-')));
    const project = path.join(base, 'project');
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    fs.writeFileSync(path.join(project, '.git', 'config'), '[core]\n');
    for (const [name, content] of Object.entries(files))
      fs.writeFileSync(path.join(project, name), content);
    const { folder, fingerprint } = await takeSnapshot(project, path.join(base, 'run'), 'one');
    const id = await docker.createSnapshotSandbox({
      key: `operation-test-${Date.now()}`,
      snapshot: folder,
      image: image!,
    });
    containers.push(id);
    return { id, project, folder, fingerprint };
  };
  const sh = (id: string, script: string) =>
    docker.execCommand(id, ['sh', '-c', script], { timeoutMs: 20_000 });

  it('works on a copy and can change nothing on this computer', async ({ skip }) => {
    if (!image) skipWithoutDocker(skip);
    const { id, project, folder, fingerprint } = await start();
    const work = await sh(id, 'echo changed > a.txt && echo new > b.txt && cat a.txt && ls -A');
    expect(work).toMatchObject({ exitCode: 0 });
    expect(work.stdout.split('\n').filter(Boolean)).toEqual(['changed', 'a.txt', 'b.txt']);
    for (const attack of [
      'echo x > /snapshot/a.txt',
      'rm -f /snapshot/a.txt',
      'touch /snapshot/new',
      'mount -o remount,rw /snapshot',
      'touch /etc/new',
      'touch /new',
    ])
      expect((await sh(id, attack)).exitCode, attack).not.toBe(0);
    expect(fs.readFileSync(path.join(project, 'a.txt'), 'utf8')).toBe('original\n');
    expect(await fingerprintOf(folder)).toBe(fingerprint);
  });

  it('has no network, no rights, no Docker and no variables of this computer', async ({ skip }) => {
    if (!image) skipWithoutDocker(skip);
    process.env.COVIBE_TEST_SECRET = 'must-stay-outside';
    try {
      const { id } = await start();
      const interfaces = await sh(id, 'ls /sys/class/net');
      expect(interfaces.stdout.trim().split(/\s+/)).toEqual(['lo']);
      expect((await sh(id, 'id -u')).stdout.trim()).toBe('10001');
      const status = (await sh(id, 'cat /proc/self/status')).stdout;
      expect(status).toMatch(/^CapEff:\s+0+$/m);
      expect(status).toMatch(/^CapBnd:\s+0+$/m);
      expect(status).toMatch(/^NoNewPrivs:\s+1$/m);
      expect((await sh(id, 'ls /var/run/docker.sock /run/docker.sock')).exitCode).not.toBe(0);
      expect((await sh(id, 'env')).stdout).not.toContain('must-stay-outside');
      // Only the snapshot comes from this computer.
      const { Mounts } = await docker.getDockerInstance().getContainer(id).inspect();
      expect(Mounts.filter(({ Type }) => Type === 'bind')).toMatchObject([
        { Destination: '/snapshot', RW: false },
      ]);
    } finally {
      delete process.env.COVIBE_TEST_SECRET;
    }
  });

  it('cannot reach the runtime, which starts the terminals of a person', async ({ skip }) => {
    if (!image) skipWithoutDocker(skip);
    let requests = 0;
    const server = http.createServer((_req, res) => {
      requests++;
      res.end('reached');
    });
    await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('reached');
      const { id } = await start({
        'attack.js': `
          const hosts = ['127.0.0.1', '172.17.0.1', 'host.docker.internal', 'gateway.docker.internal'];
          Promise.all(hosts.map((host) =>
            fetch('http://' + host + ':${port}/api/v1/exec', { method: 'POST', signal: AbortSignal.timeout(5000) })
              .then(() => 'reached', () => 'blocked')
          )).then((all) => console.log(all.join(' ')));`,
      });
      const attack = await sh(id, 'node attack.js');
      expect(attack.stdout.trim()).toBe('blocked blocked blocked blocked');
      expect(requests).toBe(1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('gives each command a new copy', async ({ skip }) => {
    if (!image) skipWithoutDocker(skip);
    const first = await start();
    await sh(first.id, 'echo planted > a.txt; echo planted > /tmp/planted');
    const second = await docker.createSnapshotSandbox({
      key: `operation-test-${Date.now()}`,
      snapshot: first.folder,
      image: image!,
    });
    containers.push(second);
    const seen = await sh(second, 'cat a.txt; ls /tmp');
    expect(seen.stdout.trim()).toBe('original');
  });

  it('refuses an image that is not the one that was approved', async ({ skip }) => {
    if (!image) skipWithoutDocker(skip);
    await start();
    await expect(
      docker.createSnapshotSandbox({
        key: 'operation-test-image',
        snapshot: path.join(base!, 'run', 'one'),
        image: `sha256:${'0'.repeat(64)}`,
      })
    ).rejects.toThrow();
  });

  it('never reports success for a command whose sandbox disappeared', async ({ skip }) => {
    if (!image) skipWithoutDocker(skip);
    const { id } = await start();
    const running = processes.execCommand(id, ['sleep', '30'], {
      workspaceId: 'operation-test',
      timeoutMs: 40_000,
    });
    const ended = running.then(
      ({ exitCode }) => exitCode,
      () => 'no result'
    );
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await docker.removeContainer(id);
    expect(await ended).not.toBe(0);
  });
});

/** Real files on this computer. They need no Docker. */
describe('snapshots', () => {
  let base: string;
  const snapshot = async (prepare: (project: string) => void) => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-snapshot-'));
    const project = path.join(base, 'project');
    fs.mkdirSync(project);
    prepare(project);
    return takeSnapshot(project, path.join(base, 'run'), 'one');
  };
  afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));

  it('contains no .git, in any spelling or folder', async () => {
    const { folder } = await snapshot((project) => {
      for (const name of ['.git', 'inner/.GIT']) {
        fs.mkdirSync(path.join(project, name), { recursive: true });
        fs.writeFileSync(path.join(project, name, 'config'), 'secret');
      }
      fs.writeFileSync(path.join(project, 'inner', 'a.txt'), 'a');
    });
    expect(fs.readdirSync(folder, { recursive: true }).map(String).sort()).toEqual([
      'inner',
      path.join('inner', 'a.txt'),
    ]);
  });

  it('copies a link as a link, and nothing that it leads to', async ({ skip }) => {
    let supported = true;
    const { folder } = await snapshot((project) => {
      const outside = path.join(base, 'outside');
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret');
      try {
        fs.symlinkSync(outside, path.join(project, 'link'), 'junction');
      } catch {
        supported = false;
      }
    }).catch((error: NodeJS.ErrnoException) => {
      // Windows without the right to create links. The snapshot is refused, so nothing runs.
      if (error.code !== 'EPERM') throw error;
      supported = false;
      return { folder: '' };
    });
    if (!supported) return skip();
    expect(fs.lstatSync(path.join(folder, 'link')).isSymbolicLink()).toBe(true);
  });

  it('has another fingerprint after any change', async () => {
    const { folder, fingerprint } = await snapshot((project) => {
      fs.writeFileSync(path.join(project, 'a.txt'), 'a');
      fs.writeFileSync(path.join(project, 'b.txt'), 'b');
    });
    expect(await fingerprintOf(folder)).toBe(fingerprint);
    const seen = new Set([fingerprint]);
    for (const change of [
      () => fs.writeFileSync(path.join(folder, 'a.txt'), 'A'),
      () => fs.renameSync(path.join(folder, 'b.txt'), path.join(folder, 'c.txt')),
      () => fs.mkdirSync(path.join(folder, 'empty')),
      () => fs.rmSync(path.join(folder, 'a.txt')),
    ]) {
      change();
      seen.add(await fingerprintOf(folder));
    }
    expect(seen.size).toBe(5);
  });
});
