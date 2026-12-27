import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DockerManager } from '../src/docker/DockerManager.js';
import { ProcessManager } from '../src/process/ProcessManager.js';
import { TestRunner } from '../src/process/TestRunner.js';
import { skipWithoutDocker } from './helpers/docker.js';

/**
 * BUG-043. The sandbox of terminals and of tests that a person starts, with a real container and a
 * project with usual rights. The rights of the files matter only on Linux. Docker Desktop hides
 * them, so the other systems show just that the same work succeeds there.
 */
describe('the sandbox of a terminal', { timeout: 60_000 }, () => {
  const docker = new DockerManager();
  const processes = new ProcessManager(docker);
  const linux = process.platform === 'linux';
  let available = false;
  let base: string | undefined;
  const containers: string[] = [];

  beforeAll(async () => {
    available = await docker.sandboxImageId().then(
      () => true,
      () => false
    );
  }, 30_000);
  afterEach(async () => {
    for (const id of containers.splice(0)) await docker.removeContainer(id);
    if (base) fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });

  const setup = async () => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-terminal-')));
    const project = path.join(base, 'project');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.writeFileSync(path.join(project, 'src', 'a.txt'), 'one\n', { mode: 0o644 });
    fs.writeFileSync(path.join(project, 'private.txt'), 'mine\n', { mode: 0o600 });
    fs.writeFileSync(path.join(project, 'old.txt'), 'old\n');
    fs.chmodSync(project, 0o755);
    const id = await docker.ensureWorkspaceContainer(`terminal-${Date.now()}`, project);
    containers.push(id);
    const run = (script: string) => processes.execCommand(id, ['sh', '-c', script]);
    return { project, id, run };
  };
  const rights = (file: string) => {
    const { uid, gid, mode } = fs.lstatSync(file);
    return { uid, gid, mode: mode & 0o777 };
  };
  const mine = linux ? { uid: process.getuid!(), gid: process.getgid!() } : {};

  it('creates, edits, renames and deletes files of the project', async ({ skip }) => {
    if (!available) skipWithoutDocker(skip);
    const { project, run } = await setup();
    for (const step of [
      'echo two >> src/a.txt',
      'echo more >> private.txt',
      'echo new > new.txt',
      'mkdir -p made/deep && echo x > made/deep/x.txt',
      'mv src/a.txt src/b.txt',
      'rm old.txt',
    ]) {
      const { exitCode, stderr } = await run(step);
      expect({ step, exitCode, stderr }).toEqual({ step, exitCode: 0, stderr: '' });
    }
    expect(fs.readFileSync(path.join(project, 'src/b.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(fs.readFileSync(path.join(project, 'private.txt'), 'utf8')).toBe('mine\nmore\n');
    expect(fs.readdirSync(project).sort()).toEqual(['made', 'new.txt', 'private.txt', 'src']);
  });

  it('leaves files that the person owns and can change', async ({ skip }) => {
    if (!available) skipWithoutDocker(skip);
    const { project, run } = await setup();
    const before = ['src/a.txt', 'private.txt', 'src', '.'].map((name) => [
      name,
      rights(path.join(project, name)),
    ]);
    expect((await run('mkdir made && echo x > made/x.txt && echo two >> src/a.txt')).exitCode).toBe(
      0
    );
    for (const name of ['made', 'made/x.txt'])
      expect(rights(path.join(project, name))).toMatchObject(mine);
    // The rights and owners of what was there did not change.
    for (const [name, was] of before)
      expect([name, rights(path.join(project, name as string))]).toEqual([name, was]);

    fs.appendFileSync(path.join(project, 'made/x.txt'), 'y\n');
    fs.rmSync(path.join(project, 'made'), { recursive: true });
    expect(fs.existsSync(path.join(project, 'made'))).toBe(false);
  });

  it('runs tests that write their results into the project', async ({ skip }) => {
    if (!available) skipWithoutDocker(skip);
    const { project, id } = await setup();
    // `npx` finds this program. The sandbox has no network, so nothing else can be started.
    const bin = path.join(project, 'node_modules/.bin/vitest');
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(
      bin,
      '#!/usr/bin/env node\nrequire("fs").writeFileSync("report.txt", "done");console.log("{}");\n',
      { mode: 0o755 }
    );
    fs.writeFileSync(path.join(project, 'package.json'), '{"name":"fixture"}');
    expect(await new TestRunner(processes).runTests(id)).toMatchObject({ passed: true });
    expect(rights(path.join(project, 'report.txt'))).toMatchObject(mine);
  });

  it.runIf(linux)('works in a Git project, and Git trusts the result', async ({ skip }) => {
    if (!available) skipWithoutDocker(skip);
    const { project } = await setup();
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: project, encoding: 'utf8' });
    git('init', '--quiet');
    git('add', '.');
    const id = await docker.ensureWorkspaceContainer(`terminal-git-${Date.now()}`, project);
    containers.push(id);
    const run = (script: string) => processes.execCommand(id, ['sh', '-c', script]);
    expect((await run('echo two >> src/a.txt && echo new > new.txt')).exitCode).toBe(0);
    expect(git('status', '--porcelain')).toContain('AM src/a.txt');
    expect((await run('echo x >> .git/config')).exitCode).not.toBe(0);
  });

  it('leaves no sandbox behind, also after the runtime was ended (BUG-069)', async ({ skip }) => {
    if (!available) skipWithoutDocker(skip);
    const { project, id: other } = await setup();
    const workspaceId = `leftover-${Date.now()}`;
    const exists = (id: string) =>
      docker.inspectContainer(id).then(
        () => true,
        () => false
      );
    // Its runtime is ended without a chance to tidy up.
    const ended = new DockerManager();
    const leftover = await ended.ensureWorkspaceContainer(workspaceId, project);
    containers.push(leftover);
    // The agent names its sandboxes differently. Another run may still use them.
    const agent = await docker.createContainer({
      workspaceId,
      containerName: `covibe-sandbox-${workspaceId}-${randomUUID()}`,
    });
    containers.push(agent);

    const next = new DockerManager();
    const [first, second] = await Promise.all([
      next.ensureWorkspaceContainer(workspaceId, project),
      next.ensureWorkspaceContainer(workspaceId, project),
    ]);
    containers.push(first);
    expect(second).toBe(first);
    expect(first).not.toBe(leftover);
    expect(await Promise.all([leftover, agent, other, first].map(exists))).toEqual([
      false,
      true,
      true,
      true,
    ]);

    await next.removeStartedContainers();
    expect(await Promise.all([agent, other, first].map(exists))).toEqual([true, true, false]);
  });
});
