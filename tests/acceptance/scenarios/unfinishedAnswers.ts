import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { createPairingServer } from '../../../apps/runtime/src/server/pairingServer.js';
import type { createRuntimePairing } from '../../../apps/runtime/src/server/runtimePairing.js';
import type { TokenManager } from '../../../apps/runtime/src/auth/tokenManager.js';
import type { Fixture } from '../fixture.ts';

/** The shipped runtime. The caller loads it, because a built copy has other file names. */
export interface RuntimeParts {
  createPairingServer: typeof createPairingServer;
  createRuntimePairing: typeof createRuntimePairing;
  TokenManager: typeof TokenManager;
}
const GEMINI = 'generativelanguage.googleapis.com';
const FILE = 'review.txt';

const answer = (parts: object[], finishReason = 'STOP') => ({
  candidates: [{ content: { role: 'model', parts }, finishReason }],
});
const call = (name: string, args: object) => ({ functionCall: { name, args } });
const read = call('read_file', { path: FILE });

/** What Gemini may answer with HTTP 200, how the run must end, and what the person must read. */
const CASES = [
  {
    name: 'a blocked request',
    answers: [{ promptFeedback: { blockReason: 'SAFETY' } }],
    ends: 'FAILED',
    says: /blocked the request \(SAFETY\)/,
  },
  {
    name: 'an answer that was stopped while it wrote a file',
    answers: [
      answer([read]),
      answer([call('write_file', { path: FILE, content: 'unfinished\n' })], 'SAFETY'),
    ],
    ends: 'FAILED',
    says: /stopped before it finished its answer \(SAFETY\)/,
  },
  { name: 'an empty answer', answers: [answer([])], ends: 'FAILED', says: /empty answer/ },
  {
    name: 'an answer that was cut off',
    answers: [answer([{ text: 'First half' }], 'MAX_TOKENS')],
    ends: 'SUCCESS',
    says: /^First half\n\n.*cut off/,
  },
  {
    name: 'a run at its step limit',
    answers: [answer([read])],
    ends: 'SUCCESS',
    says: /limit of 5 steps/,
  },
  {
    name: 'a complete answer',
    answers: [answer([{ text: 'Nothing to change.' }])],
    ends: 'SUCCESS',
    says: /^Nothing to change\.$/,
  },
] as const;

/**
 * An AI answer that did not finish is never shown or saved as a success (BUG-048). The runtime and
 * the Worker are real. The answers are scripted, and no request reaches Google.
 */
export async function unfinishedAnswersScenario(
  fixture: Fixture,
  { createPairingServer, createRuntimePairing, TokenManager }: RuntimeParts
): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'covibe-acceptance-answers-'));
  const saved = { cwd: process.cwd(), env: { ...process.env }, fetch: globalThis.fetch };
  let answers: readonly object[] = [];
  let asked = 0;
  let code = '';
  const tokens = new TokenManager();
  let server: Server | undefined;
  try {
    // Outside the repository, so the runtime cannot load a developer's .env file.
    process.chdir(base);
    delete process.env.AI_PROVIDER;
    process.env.BASE_WORKSPACE_ROOT = base;
    process.env.GEMINI_API_KEY = 'scripted-answers';
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname !== GEMINI) return saved.fetch(input, init);
      // The last answer repeats if the agent asks again.
      return Response.json(answers[Math.min(asked++, answers.length - 1)]);
    };

    const actor = await fixture.identity('Alice');
    const project = await fixture.project(actor, 'answers');
    const workspaceId = await fixture.workspace(actor, project.id);
    const root = path.join(base, '.workspaces', workspaceId);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, FILE), 'before\n');

    server = createPairingServer(tokens, {
      approvePairing: createRuntimePairing(
        tokens,
        new URL(fixture.api),
        () => {},
        async () => code
      ),
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const pairing = await fixture.post(
      actor,
      `/api/v1/workspaces/${workspaceId}/runtime/pairing`,
      tokens.getIdentity()
    );
    assert.equal(pairing.status, 200, 'The Worker gave no pairing challenge');
    const challenge = (await pairing.json()) as { code: string; challengeId: string };
    code = challenge.code;
    const send = (route: string, body: object, headers: Record<string, string> = {}) =>
      saved.fetch(local + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    const verified = await send('/api/v1/pairing/verify', {
      workspaceId,
      challengeId: challenge.challengeId,
    });
    assert.equal(verified.status, 200, 'The runtime could not pair');
    const { token } = (await verified.json()) as { token: string };

    for (const { name, answers: scripted, ends, says } of CASES) {
      const [taskId, runId] = [randomUUID(), randomUUID()];
      const prompt = `Check ${FILE}`;
      const created = await fixture.post(actor, `/api/v1/workspaces/${workspaceId}/agent/tasks`, {
        prompt,
        taskId,
        runId,
      });
      assert.equal(created.status, 201, `${name}: the task was not saved`);
      answers = scripted;
      asked = 0;
      const response = await send(
        '/api/v1/agent/run',
        { prompt, taskId, runId },
        { Authorization: `Bearer ${token}`, 'X-Workspace-Id': workspaceId }
      );
      assert.equal(response.status, 200, `${name}: the run did not start`);
      const events = (await response.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { state: string; message: string });
      const last = events.at(-1)!;
      assert.equal(last.state, ends, `${name}: ended as ${last.state}`);
      assert.match(last.message, says, `${name}: another message`);
      if (ends === 'FAILED')
        assert.ok(!events.some(({ state }) => state === 'SUCCESS'), `${name}: also a success`);
      assert.ok(
        !events.some(({ state }) => state === 'AWAITING_APPROVAL'),
        `${name}: an unfinished answer proposed a change`
      );
      assert.equal(
        fs.readFileSync(path.join(root, FILE), 'utf8'),
        'before\n',
        `${name}: the file changed`
      );

      // The website sends the end of the run to the Worker like this.
      const progress = `/api/v1/agent/tasks/${taskId}/runs/${runId}/progress`;
      assert.equal((await fixture.post(actor, progress, last)).status, 200);
      const expected = ends === 'FAILED' ? 'failed' : 'completed';
      const details = await fixture.request(actor, `/api/v1/agent/tasks/${taskId}`);
      const { task } = (await details.json()) as { task: { status: string } };
      const [run] = await fixture.rows('agent_runs', { id: runId });
      assert.deepEqual([task.status, run?.status], [expected, expected], `${name}: saved wrongly`);
    }
    fixture.report(
      'UNFINISHED_ANSWERS',
      `${CASES.length} scripted Gemini answers ended and were saved as they should, ` +
        'without a request to Google'
    );
  } finally {
    globalThis.fetch = saved.fetch;
    process.chdir(saved.cwd);
    for (const name of ['AI_PROVIDER', 'BASE_WORKSPACE_ROOT', 'GEMINI_API_KEY'])
      if (saved.env[name] === undefined) delete process.env[name];
      else process.env[name] = saved.env[name];
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
