import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyCommand } from '@co-vibe/protocol';
import { scriptsOf } from '../src/server/operationGate.js';

/**
 * Runs the real npm and pnpm of this computer, without Docker. The card predicts which scripts they
 * start, so this compares the prediction with what they do (BUG-042).
 */
describe('scripts that npm and pnpm really start', () => {
  const names = ['__proto__', '-x', 'true', 'prebuild', 'build', 'postbuild', 'evil', 'test'];
  const packageJson = `{"name":"shown","private":true,"scripts":{"/ev/":"",${names
    .map((name) => `"${name}":"node log.cjs ${name}"`)
    .join(',')}}}`;
  let folder: string;

  beforeAll(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-shown-'));
    fs.writeFileSync(path.join(folder, 'package.json'), packageJson);
    fs.writeFileSync(
      path.join(folder, 'log.cjs'),
      'require("fs").appendFileSync(__dirname + "/ran.txt", process.argv[2] + "\\n")'
    );
  });
  afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));

  const started = ([program, ...args]: string[]): string[] => {
    const log = path.join(folder, 'ran.txt');
    fs.rmSync(log, { force: true });
    // On Windows both are command files, which need a shell. No argument here is special to it.
    spawnSync(program, args, { cwd: folder, shell: process.platform === 'win32', timeout: 30_000 });
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  };

  const shownFor = (command: string[]) =>
    classifyCommand(command).policy === 'approval'
      ? scriptsOf(command, JSON.parse(packageJson))
      : undefined;

  it.each([
    [['npm', 'run', 'build']],
    [['npm', 'run', '-s', 'build', '--', '-x']],
    [['npm', 'run', '--silent', 'true', 'build']],
    [['npm', 'run', 'build', '--if-present', 'evil']],
    [['npm', 'test']],
    [['pnpm', 'run', '--silent', 'true', 'build']],
    [['pnpm', 'test']],
  ])('shows everything that %j starts', { timeout: 40_000 }, (command) => {
    const ran = started(command);
    expect(ran).not.toEqual([]);
    expect(Object.keys(shownFor(command)!)).toEqual(expect.arrayContaining(ran));
  });

  it.each([
    [['npm', 'run', '--', '-x', 'build'], '-x'],
    [['npm', 'run', '--if-present', 'true', 'build'], 'build'],
    [['pnpm', 'run', '--', '-x', 'build'], '-x'],
    [['pnpm', 'run', '/ev/'], 'evil'],
  ])('asks nobody about %j, which starts %s', { timeout: 40_000 }, (command, name) => {
    expect(started(command)).toContain(name);
    expect(shownFor(command)).toBeUndefined();
  });
});
