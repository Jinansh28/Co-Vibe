import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockerManager } from '../src/docker/DockerManager.js';
import { AgentRun, cancelRun, isolationKey, reportRun } from '../src/server/agentRuns.js';
import { readRecord, writeRecord } from '../src/server/operationJournal.js';
import {
  applyChangeSetInWorkspace,
  changeSetStateInWorkspace,
} from '../src/server/pairingServer.js';

/** Real files and real Git. Only Docker is a fake. */
describe('runs and changes that survive a runtime crash (TASK-062)', { timeout: 30_000 }, () => {
  let base: string;
  let root: string;
  let removeWorkspaceContainers: ReturnType<typeof vi.fn>;
  let docker: DockerManager;
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-runs-'));
    root = path.join(base, 'ws-runs');
    fs.mkdirSync(root);
    removeWorkspaceContainers = vi.fn(async () => {});
    docker = { removeWorkspaceContainers } as unknown as DockerManager;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  describe('a run', () => {
    it('starts once, and keeps its result', async () => {
      const run = AgentRun.start(root, 'run', 'isolation')!;
      expect(AgentRun.start(root, 'run', 'other')).toBeUndefined();
      expect(await reportRun(root, 'run', docker)).toEqual({ state: 'running' });
      run.finish('completed', 'It works.');
      expect(AgentRun.start(root, 'run', 'other')).toBeUndefined();
      const result = { state: 'completed', message: 'It works.' };
      expect(await reportRun(root, 'run', docker)).toEqual(result);
      // The answer arrived first, so a cancellation does not replace it.
      expect(await cancelRun(root, 'run', docker)).toEqual(result);
    });

    it('is refused if it was cancelled before it arrived', async () => {
      expect(await cancelRun(root, 'run', docker)).toEqual({ state: 'not_started' });
      expect(await cancelRun(root, 'run', docker)).toEqual({ state: 'not_started' });
      expect(AgentRun.start(root, 'run', 'isolation')).toBeUndefined();
    });

    it('is unknown, and not finished, if this computer never had it', async () => {
      expect(await reportRun(root, 'run', docker)).toEqual({ state: 'unknown' });
      expect(readRecord(root, 'runs', 'run')).toBeUndefined();
    });

    it('is cancelled only when everything has stopped', async () => {
      const run = AgentRun.start(root, 'run', 'isolation')!;
      expect(await cancelRun(root, 'run', docker, 20)).toEqual({ state: 'cancelling' });
      expect(run.signal.aborted).toBe(true);
      expect(readRecord(root, 'runs', 'run')?.state).toBe('cancelling');
      expect(await reportRun(root, 'run', docker)).toEqual({ state: 'cancelling' });

      const [first, second] = [cancelRun(root, 'run', docker), cancelRun(root, 'run', docker)];
      run.finish('cancelled', 'The agent has stopped.');
      const result = { state: 'cancelled', message: 'The agent has stopped.' };
      expect(await Promise.all([first, second])).toEqual([result, result]);
    });

    it('stops even if the request cannot be written down', async () => {
      const run = AgentRun.start(root, 'run', 'isolation')!;
      vi.spyOn(fs, 'openSync').mockImplementationOnce(() => {
        throw new Error('The disk is full.');
      });
      await expect(cancelRun(root, 'run', docker)).rejects.toThrow('The disk is full.');
      expect(run.signal.aborted).toBe(true);
      run.finish('cancelled');
    });

    it.each([
      ['running', 'failed'],
      ['cancelling', 'cancelled'],
    ] as const)('left %s by an earlier process ends as %s', async (state, result) => {
      writeRecord(root, 'runs', { id: 'run', state, isolationId: 'left', usesSandbox: true });
      expect(await reportRun(root, 'run', docker)).toMatchObject({ state: result });
      expect(removeWorkspaceContainers).toHaveBeenCalledWith(isolationKey(root, 'left'));
      expect(await reportRun(root, 'run', docker)).toMatchObject({ state: result });
      expect(removeWorkspaceContainers).toHaveBeenCalledTimes(1);
    });

    it('stays unfinished while its sandbox may still run a command', async () => {
      writeRecord(root, 'runs', {
        id: 'run',
        state: 'cancelling',
        isolationId: 'left',
        usesSandbox: true,
      });
      removeWorkspaceContainers.mockRejectedValueOnce(new Error('Docker is not running'));
      expect(await cancelRun(root, 'run', docker)).toMatchObject({
        state: 'cancelling',
        message: expect.stringContaining('a command may still be running'),
      });
      expect(await cancelRun(root, 'run', docker)).toMatchObject({ state: 'cancelled' });
    });

    it('is not guessed about if its record cannot be read', async () => {
      writeRecord(root, 'runs', { id: 'run', state: 'running' });
      const folder = path.join(base, '~journal', 'ws-runs', 'runs');
      fs.writeFileSync(path.join(folder, fs.readdirSync(folder)[0]), '{"id":');
      expect(() => AgentRun.start(root, 'run', 'isolation')).toThrow();
      await expect(reportRun(root, 'run', docker)).rejects.toThrow();
    });

    it('belongs to one workspace', async () => {
      const other = path.join(base, 'ws-other');
      AgentRun.start(root, 'run', 'isolation')!.finish('completed', 'Done.');
      expect(await reportRun(other, 'run', docker)).toEqual({ state: 'unknown' });
      expect(await cancelRun(other, 'run', docker)).toEqual({ state: 'not_started' });
      expect(await reportRun(root, 'run', docker)).toMatchObject({ state: 'completed' });
    });

    it('keeps unfinished records when it removes old ones', () => {
      writeRecord(root, 'runs', { id: 'open', state: 'running' });
      writeRecord(root, 'runs', { id: 'closed', state: 'completed' });
      const folder = path.join(base, '~journal', 'ws-runs', 'runs');
      for (const name of fs.readdirSync(folder)) fs.utimesSync(path.join(folder, name), 1, 1);
      for (let index = 0; index < 1_000; index++)
        fs.writeFileSync(path.join(folder, `${index}.json`), '{"state":"completed"}');
      writeRecord(root, 'runs', { id: 'new', state: 'running' });
      expect(readRecord(root, 'runs', 'open')).toBeDefined();
      expect(readRecord(root, 'runs', 'closed')).toBeUndefined();
      expect(readRecord(root, 'runs', 'new')).toBeDefined();
    });
  });

  describe('a change', () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
    const write = (name: string, text: string) => fs.writeFileSync(path.join(root, name), text);
    let change: { patch: string; baseRevision: string; changedFiles: string[] };
    const apply = (acceptedHunks?: string[]) =>
      applyChangeSetInWorkspace(root, { changeSetId: 'c', remoteChangeSet: change, acceptedHunks });
    const state = () => changeSetStateInWorkspace(root, 'c', change);
    /** What a runtime leaves behind that stops while it applies the change. */
    const crash = () => writeRecord(root, 'changes', { id: 'c', state: 'applying' });

    beforeEach(() => {
      git('init', '--quiet');
      git('config', 'core.autocrlf', 'false');
      git('config', 'user.name', 'Test');
      git('config', 'user.email', 'test@example.invalid');
      for (const name of ['a.txt', 'b.txt']) write(name, 'old\n');
      git('add', '.');
      git('commit', '--quiet', '-m', 'base');
      for (const name of ['a.txt', 'b.txt']) write(name, 'new\n');
      change = {
        patch: git('diff'),
        baseRevision: git('rev-parse', 'HEAD').trim(),
        changedFiles: ['a.txt', 'b.txt'],
      };
      git('checkout', '--quiet', '--', '.');
    });

    it('is applied once, however often it is approved', async () => {
      expect(await state()).toBe('none');
      const results = await Promise.all([apply(), apply()]);
      expect(results.map(({ status }) => status)).toEqual(['accepted', 'accepted']);
      expect([read('a.txt'), read('b.txt')]).toEqual(['new\n', 'new\n']);
      // The person undoes it. A repeated approval must not bring it back.
      for (const name of ['a.txt', 'b.txt']) write(name, 'old\n');
      expect(await apply()).toMatchObject({ status: 'accepted' });
      expect(read('a.txt')).toBe('old\n');
      expect(await state()).toBe('accepted');
    });

    it('has not happened if the runtime stopped before the first file changed', async () => {
      crash();
      expect(await state()).toBe('none');
      crash();
      expect(await apply()).toMatchObject({ status: 'accepted' });
      expect(read('b.txt')).toBe('new\n');
    });

    it('is recognised as applied if only its result is missing', async () => {
      for (const name of ['a.txt', 'b.txt']) write(name, 'new\n');
      crash();
      expect(await apply()).toMatchObject({ status: 'accepted' });
      crash();
      expect(await state()).toBe('accepted');
    });

    it('is left alone if only some files have it, until a person has settled them', async () => {
      write('a.txt', 'new\n');
      crash();
      expect(await state()).toBe('interrupted');
      expect(await apply()).toMatchObject({ status: 'unknown' });
      expect([read('a.txt'), read('b.txt')]).toEqual(['new\n', 'old\n']);
      write('a.txt', 'old\n');
      expect(await state()).toBe('none');
    });

    it('leaves nothing behind if it does not fit', async () => {
      write('a.txt', 'someone else\n');
      expect(await apply()).toMatchObject({ status: 'conflicted' });
      expect(await state()).toBe('none');
      expect([read('a.txt'), read('b.txt')]).toEqual(['someone else\n', 'old\n']);
    });

    it('is not applied if the intention cannot be written down', async () => {
      vi.spyOn(fs, 'openSync').mockImplementationOnce(() => {
        throw new Error('The disk is full.');
      });
      await expect(apply()).rejects.toThrow('The disk is full.');
      expect([read('a.txt'), read('b.txt')]).toEqual(['old\n', 'old\n']);
      expect(await apply()).toMatchObject({ status: 'accepted' });
    });
  });
});
