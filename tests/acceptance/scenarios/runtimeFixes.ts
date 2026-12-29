import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { extractPatchHunkIds } from '../../../packages/git/src/diffParser.ts';
import { testEmail } from '../../../scripts/staging/testResources.ts';
import { pause, until, type Fixture } from '../fixture.ts';
import { git } from '../runtimes.ts';
import type { Person, TwoRuntimes } from './independentRuntimes.ts';

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
/** Sandboxes of this workspace. Its ID is new in each test, so they belong to the test. */
const sandboxes = (workspaceId: string) =>
  docker('ps', '--all', '--format', '{{.Names}}', '--filter', `name=covibe-sandbox-${workspaceId}-`)
    .split('\n')
    .filter(Boolean);
export function removeSandboxes(workspaceId: string) {
  const names = sandboxes(workspaceId);
  if (names.length) docker('rm', '--force', ...names);
}

/** Sends the address and host exactly as given. `fetch` would correct them. */
const raw = (url: string, target: string, host = '127.0.0.1') =>
  new Promise<number>((resolve, reject) => {
    const { hostname, port } = new URL(url);
    const request = http.request({ hostname, port, path: target, headers: { host } }, (answer) => {
      answer.resume();
      resolve(answer.statusCode!);
    });
    request.on('error', reject);
    request.end();
  });

/**
 * Checks fixes of 2026-12-27 in the shipped runtime, with real Docker and Git. Returns the bugs
 * whose own scenario passed. The AI model is scripted.
 */
export async function runtimeFixesScenario(two: TwoRuntimes): Promise<string[]> {
  const { fixture, workspaceId, alice } = two;
  const passed: string[] = [];
  const fileOf = (name: string) => path.join(alice.computer.root, name);
  const run = async (script: string, person: Person = alice) => {
    const response = await person.runtime.call(person.grant, workspaceId, '/api/v1/exec', {
      cmd: 'node',
      args: [script],
    });
    assert.equal(response.status, 200, `running ${script}`);
    const lines = (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { stream: string; chunk?: string; exitCode?: number });
    return {
      exitCode: lines.at(-1)!.exitCode,
      shown: lines
        .filter(({ stream }) => stream === 'stdout')
        .map(({ chunk }) => chunk)
        .join(''),
    };
  };

  // BUG-058: each of these ended the runtime.
  const { url } = alice.runtime;
  assert.equal(await raw(url, '//'), 404);
  assert.equal(await raw(url, '/health', 'a b['), 200);
  assert.equal(await raw(url, 'http://['), 400);
  assert.equal(await raw(url, '*'), 400);
  assert.equal((await fetch(`${url}/health`)).status, 200, 'the runtime goes on');
  passed.push('BUG-058');

  // BUG-061: these name the whole project.
  for (const query of ['', '?path=', '?path=.', '?path=folder/..'])
    for (const method of ['DELETE', 'POST']) {
      const answer = await fetch(`${url}/api/v1/files${query}`, {
        method,
        headers: {
          Authorization: `Bearer ${alice.grant}`,
          'X-Workspace-Id': workspaceId,
          'Content-Type': 'application/json',
        },
        body: method === 'POST' ? JSON.stringify({ type: 'folder' }) : undefined,
      });
      assert.equal(answer.status, 400, `${method} "${query}"`);
      assert.ok(fs.existsSync(fileOf('shared.txt')), `${method} "${query}" kept the project`);
    }
  passed.push('BUG-061');

  // BUG-073: the page is closed while its first command waits for the sandbox. Before that, the
  // runtime asks the Worker for permission, which takes longer with a hosted one.
  fs.writeFileSync(
    fileOf('late.js'),
    "setTimeout(() => require('fs').writeFileSync('late.txt', 'ran'), 1000);\n"
  );
  const page = new AbortController();
  const closed = fetch(`${url}/api/v1/exec`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${alice.grant}`,
      'X-Workspace-Id': workspaceId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ cmd: 'node', args: ['late.js'] }),
    signal: page.signal,
  }).then(
    () => 'answered',
    () => 'closed'
  );
  await until('the sandbox to be created', () => sandboxes(workspaceId).length === 1, 60_000);
  page.abort();
  assert.equal(await closed, 'closed', 'the page closed before the command began');
  await pause(5000);
  assert.ok(!fs.existsSync(fileOf('late.txt')), 'the command of a closed page ran');
  passed.push('BUG-073');

  // BUG-069: two commands at once in a workspace without a sandbox, after its runtime was killed.
  fs.writeFileSync(fileOf('hello.js'), "console.log('hello');\n");
  const [left] = sandboxes(workspaceId);
  await alice.runtime.stop();
  alice.runtime = await alice.computer.start();
  alice.grant = await alice.runtime.pair(alice.actor, workspaceId);
  assert.deepEqual(sandboxes(workspaceId), [left], 'a killed runtime leaves its sandbox');
  const both = await Promise.all([run('hello.js'), run('hello.js')]);
  for (const { exitCode, shown } of both) assert.deepEqual([exitCode, shown], [0, 'hello\n']);
  const now = sandboxes(workspaceId);
  assert.equal(now.length, 1, 'two commands share one sandbox');
  assert.notEqual(now[0], left, 'the old sandbox is replaced');
  passed.push('BUG-069');

  // BUG-063: the values are made here, so that nothing in this file looks like a secret.
  fs.writeFileSync(
    fileOf('cut.js'),
    `const values = ['AI' + 'za' + 'Q'.repeat(35), 'gh' + 'p_' + 'w'.repeat(36), 'PASS' + 'WORD=hiddenvalue'];
(async () => {
  for (const value of values) for (const at of [2, 5, 12]) {
    process.stdout.write(value.slice(0, at));
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.stdout.write(value.slice(at) + '\\n');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
})();
`
  );
  const { shown } = await run('cut.js');
  assert.equal(shown.split('[REDACTED_SECRET]').length - 1, 9, 'each value is hidden');
  assert.doesNotMatch(shown, /Q{5}|w{5}|hidden/, 'no part of a value is shown');
  passed.push('BUG-063');

  // BUG-065: one of two changes in a file with Windows line ends.
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
  const text = (changed: number[]) =>
    lines.map((line, i) => (changed.includes(i) ? `changed ${i}` : line) + '\r\n').join('');
  fs.writeFileSync(fileOf('windows.txt'), text([]));
  fs.writeFileSync(fileOf('slow.js'), "setTimeout(() => console.log('finished'), 60000);\n");
  git(alice.computer.root, 'add', 'windows.txt', 'slow.js');
  git(alice.computer.root, 'commit', '--quiet', '-m', 'Files of the check');
  // The scripted model adds the last "\n" by itself.
  const events = await agent(alice, workspaceId, {
    prompt: `Edit windows.txt to "${text([2, 28]).slice(0, -1)}"`,
  });
  const change = events.find(({ state }) => state === 'AWAITING_APPROVAL')?.diffData;
  assert.ok(change, `a proposed change instead of ${JSON.stringify(events.at(-1))}`);
  // The website names the changes in the same way.
  const hunks = extractPatchHunkIds(String(change.patch));
  assert.equal(hunks.length, 2, 'two separate changes');
  const accepted = await alice.runtime.call(
    alice.grant,
    workspaceId,
    `/api/v1/changesets/${change.changeSetId}/accept`,
    { acceptedHunks: [hunks[1]] }
  );
  assert.equal(accepted.status, 200, 'accepting one of two changes');
  assert.equal(fs.readFileSync(fileOf('windows.txt'), 'utf8'), text([28]));
  passed.push('BUG-065');

  // BUG-053: the task is cancelled while its approved command runs.
  const [taskId, runId] = [randomUUID(), randomUUID()];
  const prompt = 'Run ["node","slow.js"]';
  const tasks = `/api/v1/workspaces/${workspaceId}/agent/tasks`;
  assert.equal((await fixture.post(alice.actor, tasks, { prompt, taskId, runId })).status, 201);
  const running = agent(alice, workspaceId, { prompt, taskId, runId });
  const operation = async () => (await fixture.rows('agent_operations', { run_id: runId }))[0];
  await until('the request for approval', operation, 60_000);
  const { id, digest } = await operation();
  const approved = await fixture.post(alice.actor, `/api/v1/agent/operations/${id}/approve`, {
    digest,
  });
  assert.equal(approved.status, 200, 'approving the command');
  const agents = () => sandboxes(workspaceId).filter((name) => !/-\d{13}$/.test(name));
  await until('the sandbox of the agent', () => agents().length === 1, 60_000);
  await until('the command to run', async () => (await operation()).status === 'executing', 60_000);
  await pause(2000);
  const cancelled = await fixture.post(
    alice.actor,
    `/api/v1/agent/tasks/${taskId}/runs/${runId}/cancel`,
    {}
  );
  assert.equal(cancelled.status, 200, 'cancelling the task');
  assert.equal((await running).at(-1)!.state, 'CANCELLED');
  const end = await operation();
  assert.deepEqual([end.status, end.exit_code], ['stopped', null], 'the end of the command');
  await until('the sandbox of the agent to be removed', () => !agents().length);
  passed.push('BUG-053');

  return passed;
}

async function agent({ runtime, grant }: Person, workspaceId: string, body: object) {
  const response = await runtime.call(grant, workspaceId, '/api/v1/agent/run', body);
  assert.equal(response.status, 200, 'starting the agent');
  return (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, any>);
}

/** Counts as a test runner for the runtime. Its one test never passes. */
const FAILING_MOCHA = `#!/usr/bin/env node
console.log(JSON.stringify({ failures: [{ fullTitle: 'sum adds', err: { message: 'expected 1 to be 2 in sum' } }] }));
process.exit(1);
`;

/**
 * BUG-064, 079 and 084 with the shipped runtime, real Docker and Git. The model speaks the protocol
 * of Ollama, refuses the same arguments, and never repairs anything.
 */
export async function failedRepairScenario(two: TwoRuntimes): Promise<string[]> {
  const { fixture, workspaceId, alice, model } = two;
  const { root } = alice.computer;
  fs.mkdirSync(path.join(root, 'node_modules/.bin'), { recursive: true });
  const files = {
    'package.json': '{ "name": "repair", "devDependencies": { "mocha": "11.0.0" } }\n',
    'sum.js': 'export function sum() { return 1; } // before\n',
    'node_modules/.bin/mocha': FAILING_MOCHA,
  };
  for (const [name, content] of Object.entries(files))
    fs.writeFileSync(path.join(root, name), content, { mode: 0o755 });
  git(root, 'add', '--force', '.');
  git(root, 'update-index', '--chmod=+x', 'node_modules/.bin/mocha');
  git(root, 'commit', '--quiet', '-m', 'A project whose test fails');

  const [taskId, runId] = [randomUUID(), randomUUID()];
  const prompt = 'Edit sum.js to "export function sum() { return 3; } // after" (broken first)';
  const tasks = `/api/v1/workspaces/${workspaceId}/agent/tasks`;
  assert.equal((await fixture.post(alice.actor, tasks, { prompt, taskId, runId })).status, 201);
  let ended = false;
  const running = agent(alice, workspaceId, { prompt, taskId, runId }).finally(
    () => (ended = true)
  );
  running.catch(() => {});
  const approved = new Set<string>();
  while (!ended) {
    for (const { id, digest, status } of await fixture.rows('agent_operations', {
      run_id: runId,
    })) {
      if (status !== 'pending' || approved.has(id)) continue;
      approved.add(id);
      await fixture.post(alice.actor, `/api/v1/agent/operations/${id}/approve`, { digest });
    }
    await pause(200);
  }
  const events = await running;
  const shown = JSON.stringify(events);
  assert.equal(approved.size, 4, `one test run and three repairs were approved: ${shown}`);
  assert.equal(events.at(-1)!.state, 'FAILED');
  assert.match(shown, /Failed to repair tests/, 'BUG-064: the reason');
  assert.match(shown, /expected 1 to be 2 in sum/, 'BUG-064: the test that still fails');
  // The model refuses the next request if it gets its unreadable arguments back.
  assert.doesNotMatch(shown, /must be an object/, 'BUG-079');
  const context = model.last.slice(model.last.indexOf('Updated Context for Repair'));
  assert.match(context, /sum\.js[\s\S]*after/, 'BUG-084: the file as the agent left it');
  assert.doesNotMatch(context, /before/, 'BUG-084: not as it was');
  return ['BUG-064', 'BUG-079', 'BUG-084'];
}

/** BUG-088: a new person gets the address that another account had before, and nothing of theirs. */
export async function reusedAddressScenario(fixture: Fixture): Promise<void> {
  const before = await fixture.identity('Mover');
  const project = await fixture.project(before, 'moved');
  const moved = testEmail(fixture.target.identities, fixture.runId, 'Moved');
  const changed = await fixture.admin(`/auth/v1/admin/users/${before.id}`, {
    method: 'PUT',
    body: JSON.stringify({ email: moved, email_confirm: true }),
  });
  assert.equal(changed.status, 200, 'changing the address');

  const next = await fixture.identity('Mover');
  assert.equal(next.email, before.email, 'the new account has the old address');
  await fixture.project(next, 'next');
  const [[old], [own]] = await Promise.all(
    [before, next].map(({ id }) => fixture.rows('users', { auth_user_id: id }))
  );
  assert.notEqual(old.id, own.id, 'two people');
  assert.deepEqual([old.email, own.email], [moved, next.email], 'each with their own address');
  const status = async (actor: typeof next) =>
    (await fixture.request(actor, `/api/v1/projects/${project.id}`)).status;
  assert.equal(await status(before), 200, 'the first person keeps the project');
  assert.notEqual(await status(next), 200, 'the new person does not get it');
}
